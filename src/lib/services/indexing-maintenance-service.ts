import "server-only";
import { prisma } from "@/lib/prisma";
import { getGitHubBranchHead } from "@/lib/integrations/github-head";
import { resolveEffectiveIndexingSettings } from "@/lib/indexing/file-exclusions";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import { processWorkspaceSnapshotCleanupTasks } from "@/lib/services/workspace-settings-service";
import { processDueWorkspaceGitHubDisconnects } from "@/lib/services/github-disconnect-service";
import { indexWorkspaceRepository } from "@/lib/services/indexing-service";
import { queueAutomaticIndexJob } from "@/lib/services/indexing-settings-service";
import { ServiceError } from "@/lib/services/errors";
import { lockWorkspaceForMutation } from "@/lib/services/workspace-service";
import { can, type SettingsRole } from "@/lib/settings/permissions";

const MAX_HEAD_CHECKS_PER_RUN = 100;
const MAX_JOBS_PER_RUN = 12;
const MAX_RETENTION_WORKSPACES_PER_RUN = 25;
const MAX_INDEX_JOB_ATTEMPTS = 3;
const STALE_INDEX_JOB_MS = 30 * 60 * 1000;

export function isSafeToPruneRevision(
  revision: { readonly id: string; readonly commitSha: string; readonly committedAt: Date | null; readonly createdAt: Date; readonly hasInvestigations: boolean; readonly hasEvidence: boolean },
  options: { readonly cutoff: Date; readonly currentRevisionId: string | null; readonly savedCommitShas: ReadonlySet<string> },
): boolean {
  const revisionDate = revision.committedAt ?? revision.createdAt;
  return revision.id !== options.currentRevisionId &&
    revisionDate < options.cutoff &&
    !revision.hasInvestigations &&
    !revision.hasEvidence &&
    !options.savedCommitShas.has(revision.commitSha);
}

export function shouldRetryInterruptedIndexJob(attemptCount: number): boolean {
  return attemptCount < MAX_INDEX_JOB_ATTEMPTS;
}

export function protectedCommitShas(savedCommitShas: readonly string[], headCommitSha: string | null): Set<string> {
  return new Set([...savedCommitShas, ...(headCommitSha ? [headCommitSha] : [])]);
}

function concurrencyMap<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  return Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  })).then(() => results);
}

async function pollRepositoryHeads(): Promise<{ checked: number; queued: number; rateLimited: number; skipped: number }> {
  const candidates = await prisma.repository.findMany({
    where: {
      provider: "GITHUB",
      syncUserId: { not: null },
      workspace: { is: { githubDisconnects: { none: { canceledAt: null, completedAt: null } } } },
      OR: [
        { autoIndexOverride: true },
        { autoIndexOverride: null, workspace: { is: { autoIndexOnNewCommit: true } } },
      ],
      AND: [{ OR: [{ lastHeadCheckAt: null }, { lastHeadCheckAt: { lt: new Date(Date.now() - 5 * 60 * 1000) } }] }],
    },
    take: MAX_HEAD_CHECKS_PER_RUN,
    orderBy: [{ lastHeadCheckAt: "asc" }, { updatedAt: "asc" }],
    select: {
      id: true, workspaceId: true, owner: true, name: true, defaultBranch: true,
      trackedBranchOverride: true, autoIndexOverride: true, syncUserId: true,
      headEtag: true, lastCheckedHeadSha: true,
      currentRevision: { select: { commitSha: true } },
      workspace: { select: { autoIndexOnNewCommit: true } },
    },
  });
  const eligibleCandidates = candidates.filter((repository) => resolveEffectiveIndexingSettings(
    { skipBuiltIns: true, exclusionPatterns: "", autoIndexOnNewCommit: repository.workspace.autoIndexOnNewCommit },
    { autoIndexOverride: repository.autoIndexOverride },
  ).autoIndexOnNewCommit && repository.syncUserId);
  let rateLimited = 0;
  let skipped = 0;
  let queued = 0;
  let checked = 0;
  const outcomes = await concurrencyMap(eligibleCandidates, 4, async (repository) => {
    const syncUserId = repository.syncUserId!;
    const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: repository.workspaceId, userId: syncUserId } }, select: { id: true } });
    if (!membership) { skipped += 1; return; }
    try {
      const token = await getGitHubAccessTokenForUser(syncUserId);
      const result = await getGitHubBranchHead(token, repository.owner, repository.name, repository.trackedBranchOverride ?? repository.defaultBranch, repository.headEtag);
      const stillEligible = await prisma.$transaction(async (tx) => {
        await lockWorkspaceForMutation(tx, repository.workspaceId);
        const current = await tx.repository.findUnique({
          where: { id_workspaceId: { id: repository.id, workspaceId: repository.workspaceId } },
          select: { syncUserId: true },
        });
        if (current?.syncUserId !== syncUserId) return false;
        const currentMembership = await tx.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: repository.workspaceId, userId: syncUserId } },
          select: { id: true },
        });
        if (!currentMembership) return false;
        await tx.repository.update({
          where: { id_workspaceId: { id: repository.id, workspaceId: repository.workspaceId } },
          data: { headEtag: result.etag, ...(result.notModified ? {} : { lastCheckedHeadSha: result.sha }), lastHeadCheckAt: new Date() },
        });
        return true;
      });
      if (!stillEligible) { skipped += 1; return; }
      checked += 1;
      const latestSha = result.notModified ? repository.lastCheckedHeadSha : result.sha;
      if (latestSha && latestSha !== repository.currentRevision?.commitSha) {
        if (await queueAutomaticIndexJob(repository.workspaceId, repository.id)) queued += 1;
      }
    } catch (error) {
      if (error instanceof ServiceError && error.statusCode === 429) {
        rateLimited += 1;
      }
      else skipped += 1;
      await prisma.$transaction(async (tx) => {
        await lockWorkspaceForMutation(tx, repository.workspaceId);
        const currentMembership = await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: repository.workspaceId, userId: syncUserId } }, select: { id: true } });
        if (!currentMembership) return;
        await tx.repository.updateMany({ where: { id: repository.id, workspaceId: repository.workspaceId, syncUserId }, data: { lastHeadCheckAt: new Date() } });
      }).catch(() => undefined);
    }
  });
  void outcomes;
  return { checked, queued, rateLimited, skipped };
}

export async function processQueuedIndexJobs(
  limit = MAX_JOBS_PER_RUN,
  dependencies: { readonly db?: typeof prisma; readonly runIndex?: typeof indexWorkspaceRepository; readonly workspaceId?: string } = {},
): Promise<{ completed: number; retried: number; failed: number }> {
  const db = dependencies.db ?? prisma;
  const runIndex = dependencies.runIndex ?? indexWorkspaceRepository;
  let completed = 0;
  let retried = 0;
  let failed = 0;
  for (let i = 0; i < limit; i += 1) {
    const job = await db.repositoryIndexJob.findFirst({
      where: {
        ...(dependencies.workspaceId ? { workspaceId: dependencies.workspaceId } : {}),
        status: "PENDING",
        availableAt: { lte: new Date() },
        workspace: { is: { githubDisconnects: { none: { canceledAt: null, completedAt: null } } } },
      },
      orderBy: { createdAt: "asc" },
      include: { repository: true },
    });
    if (!job) break;
    const claim = await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, job.workspaceId);
      const current = await tx.repositoryIndexJob.findUnique({
        where: { id: job.id },
        select: {
          id: true,
          status: true,
          requestedByUserId: true,
          repository: { select: { id: true, workspaceId: true, owner: true, name: true, syncUserId: true } },
        },
      });
      if (!current || current.status !== "PENDING") return { claimed: false, failed: false, repository: null, syncUserId: null };
      const requester = current.requestedByUserId
        ? await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: current.requestedByUserId } },
            select: { role: true },
          })
        : null;
      const syncUserId = current.repository.syncUserId ?? current.requestedByUserId;
      const syncMembership = syncUserId
        ? await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: syncUserId } },
            select: { id: true },
          })
        : null;
      const requesterCanIndex = current.requestedByUserId === null || (requester !== null && can(requester.role as SettingsRole, "INDEX_REPOSITORIES"));
      if (!requesterCanIndex || !syncMembership) {
        const failedJob = await tx.repositoryIndexJob.updateMany({
          where: { id: current.id, workspaceId: job.workspaceId, status: "PENDING" },
          data: { status: "FAILED", completedAt: new Date(), lastError: "The requesting member or assigned GitHub account no longer has workspace access." },
        });
        return { claimed: false, failed: failedJob.count > 0, repository: null, syncUserId: null };
      }
      const result = await tx.repositoryIndexJob.updateMany({
        where: { id: job.id, workspaceId: job.workspaceId, status: "PENDING" },
        data: { status: "PROCESSING", startedAt: new Date(), attemptCount: { increment: 1 } },
      });
      return { claimed: result.count > 0, failed: false, repository: current.repository, syncUserId };
    }).catch((error: unknown) => {
      // Workspace deletion cascades the queued job. A worker that selected it
      // just before deletion should treat that as a stale queue item.
      if (error instanceof ServiceError && error.statusCode === 404) {
        return { claimed: false, failed: false, repository: null, syncUserId: null };
      }
      throw error;
    });
    if (claim.failed) { failed += 1; continue; }
    if (!claim.claimed || !claim.repository) continue;

    const repository = claim.repository;
    const syncUserId = claim.syncUserId;
    try {
      if (!syncUserId) throw new ServiceError("BAD_REQUEST", 400, "No GitHub OAuth account is assigned to this repository.");

      let actorUserId = job.requestedByUserId;
      if (!actorUserId) {
        const administrator = await prisma.workspaceMember.findFirst({ where: { workspaceId: job.workspaceId, role: { in: ["OWNER", "ADMIN"] } }, orderBy: { createdAt: "asc" }, select: { userId: true } });
        actorUserId = administrator?.userId ?? null;
      }
      if (!actorUserId) throw new ServiceError("FORBIDDEN", 403, "No workspace administrator is available to run indexing.");

      await runIndex(actorUserId, job.workspaceId, repository.id, {}, {
        checkoutSource: { type: "github", owner: repository.owner, name: repository.name, userId: syncUserId },
        forceReindex: job.kind === "WORKSPACE_REINDEX",
      });
      const finalStatus = await db.$transaction(async (tx) => {
        await lockWorkspaceForMutation(tx, job.workspaceId);
        const current = await tx.repositoryIndexJob.findUnique({
          where: { id: job.id },
          select: { id: true, status: true, requestedByUserId: true, repository: { select: { syncUserId: true } } },
        });
        if (!current || current.status !== "PROCESSING") return "gone" as const;
        const requestedBy = current.requestedByUserId
          ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: current.requestedByUserId } }, select: { role: true } })
          : null;
        const currentSyncUserId = current.repository.syncUserId ?? current.requestedByUserId;
        const currentSyncMembership = currentSyncUserId
          ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: currentSyncUserId } }, select: { id: true } })
          : null;
        const requesterCanIndex = current.requestedByUserId === null || (requestedBy !== null && can(requestedBy.role as SettingsRole, "INDEX_REPOSITORIES"));
        if (!requesterCanIndex || !currentSyncMembership) {
          await tx.repositoryIndexJob.updateMany({
            where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING" },
            data: { status: "FAILED", completedAt: new Date(), lastError: "The requesting member or assigned GitHub account no longer has workspace access." },
          });
          return "failed" as const;
        }
        const updated = await tx.repositoryIndexJob.updateMany({ where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING" }, data: { status: "COMPLETED", completedAt: new Date(), lastError: null } });
        return updated.count ? "completed" as const : "gone" as const;
      }).catch((error: unknown) => {
        if (error instanceof ServiceError && error.statusCode === 404) return "gone" as const;
        throw error;
      });
      if (finalStatus === "completed") completed += 1;
      else if (finalStatus === "failed") failed += 1;
    } catch (error) {
      const retryable = error instanceof ServiceError && (error.statusCode === 429 || error.statusCode >= 500);
      const attemptNumber = job.attemptCount + 1;
      const canRetry = retryable && attemptNumber < MAX_INDEX_JOB_ATTEMPTS;
      const failureStatus = await db.$transaction(async (tx) => {
        await lockWorkspaceForMutation(tx, job.workspaceId);
        const current = await tx.repositoryIndexJob.findUnique({
          where: { id: job.id },
          select: { id: true, status: true, requestedByUserId: true, repository: { select: { syncUserId: true } } },
        });
        if (!current || current.status !== "PROCESSING") return "gone" as const;
        const requestedBy = current.requestedByUserId
          ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: current.requestedByUserId } }, select: { role: true } })
          : null;
        const currentSyncUserId = current.repository.syncUserId ?? current.requestedByUserId;
        const currentSyncMembership = currentSyncUserId
          ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: currentSyncUserId } }, select: { id: true } })
          : null;
        const requesterCanIndex = current.requestedByUserId === null || (requestedBy !== null && can(requestedBy.role as SettingsRole, "INDEX_REPOSITORIES"));
        const mayRetry = canRetry && requesterCanIndex && currentSyncMembership !== null;
        const updated = await tx.repositoryIndexJob.updateMany({
          where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING" },
          data: mayRetry
            ? { status: "PENDING", availableAt: new Date(Date.now() + 60_000 * attemptNumber), startedAt: null, lastError: "Indexing will retry after a temporary service error." }
            : { status: "FAILED", completedAt: new Date(), lastError: requesterCanIndex && currentSyncMembership ? (error instanceof ServiceError ? error.message.slice(0, 240) : "Indexing failed.") : "The requesting member or assigned GitHub account no longer has workspace access." },
        });
        return updated.count ? (mayRetry ? "retried" as const : "failed" as const) : "gone" as const;
      }).catch((statusError: unknown) => {
        if (statusError instanceof ServiceError && statusError.statusCode === 404) return "gone" as const;
        throw statusError;
      });
      if (failureStatus === "retried") retried += 1;
      else if (failureStatus === "failed") failed += 1;
    }
  }
  return { completed, retried, failed };
}

export async function recoverStaleIndexJobs(db: typeof prisma = prisma): Promise<{ retried: number; failed: number }> {
  const staleBefore = new Date(Date.now() - STALE_INDEX_JOB_MS);
  const staleJobs = await db.repositoryIndexJob.findMany({
    where: { status: "PROCESSING", startedAt: { lt: staleBefore } },
    take: 50,
    orderBy: { startedAt: "asc" },
    select: { id: true, workspaceId: true },
  });
  let retried = 0;
  let failed = 0;
  for (const job of staleJobs) {
    const outcome = await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, job.workspaceId);
      const current = await tx.repositoryIndexJob.findUnique({
        where: { id: job.id },
        select: {
          id: true,
          status: true,
          startedAt: true,
          attemptCount: true,
          requestedByUserId: true,
          repository: { select: { syncUserId: true } },
        },
      });
      if (!current || current.status !== "PROCESSING" || !current.startedAt || current.startedAt >= staleBefore) return null;

      const requester = current.requestedByUserId
        ? await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: current.requestedByUserId } },
            select: { role: true },
          })
        : null;
      const syncUserId = current.repository.syncUserId ?? current.requestedByUserId;
      const syncMembership = syncUserId
        ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: syncUserId } }, select: { id: true } })
        : null;
      const requesterCanIndex = current.requestedByUserId === null || (requester !== null && can(requester.role as SettingsRole, "INDEX_REPOSITORIES"));
      const stillAuthorized = requesterCanIndex && syncMembership !== null;
      const shouldRetry = stillAuthorized && shouldRetryInterruptedIndexJob(current.attemptCount);
      const updated = await tx.repositoryIndexJob.updateMany({
        where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING", startedAt: { lt: staleBefore } },
        data: shouldRetry
          ? { status: "PENDING", availableAt: new Date(), startedAt: null, lastError: "Indexing will retry after an interrupted worker run." }
          : {
              status: "FAILED",
              completedAt: new Date(),
              lastError: stillAuthorized
                ? "Indexing stopped before the worker completed."
                : "The requesting member or assigned GitHub account no longer has workspace access.",
            },
      });
      return updated.count ? (shouldRetry ? "retried" as const : "failed" as const) : null;
    });
    if (outcome === "retried") retried += 1;
    else if (outcome === "failed") failed += 1;
  }
  return { retried, failed };
}

async function enforceHistoryRetention(): Promise<{ revisionsDeleted: number; commitsDeleted: number; snapshotFilesQueued: number }> {
  const workspaces = await prisma.workspace.findMany({
    where: { historyRetentionDays: { in: [30, 90, 180, 365] } },
    select: { id: true, historyRetentionDays: true, repositories: { select: { id: true, currentRevisionId: true, currentRevision: { select: { commitSha: true } } } } },
    take: MAX_RETENTION_WORKSPACES_PER_RUN,
  });
  let revisionsDeleted = 0;
  let commitsDeleted = 0;
  let snapshotFilesQueued = 0;
  const now = Date.now();

  for (const workspace of workspaces) {
    const cutoff = new Date(now - workspace.historyRetentionDays * 24 * 60 * 60 * 1000);
    let workspaceRevisionsDeleted = 0;
    let workspaceCommitsDeleted = 0;
    for (const repository of workspace.repositories) {
      const saved = await prisma.investigation.findMany({ where: { repositoryId: repository.id, commitSha: { not: null } }, select: { commitSha: true } });
      const protectedShas = [...protectedCommitShas(
        saved.flatMap((item) => item.commitSha ? [item.commitSha] : []),
        repository.currentRevision?.commitSha ?? null,
      )];
      const oldRevisions = await prisma.repositoryRevision.findMany({
        where: {
          repositoryId: repository.id,
          OR: [{ committedAt: { lt: cutoff } }, { committedAt: null, createdAt: { lt: cutoff } }],
        },
        orderBy: { createdAt: "asc" },
        take: 500,
        select: {
          id: true, commitSha: true, committedAt: true, createdAt: true,
          graphSnapshots: { select: { storageKey: true } },
          investigations: { select: { id: true }, take: 1 },
          evidence: { select: { id: true }, take: 1 },
        },
      });
      const safeRevisions = oldRevisions.filter((revision) => isSafeToPruneRevision({
        id: revision.id,
        commitSha: revision.commitSha,
        committedAt: revision.committedAt,
        createdAt: revision.createdAt,
        hasInvestigations: revision.investigations.length > 0,
        hasEvidence: revision.evidence.length > 0,
      }, { cutoff, currentRevisionId: repository.currentRevisionId, savedCommitShas: new Set(protectedShas) }));
      if (safeRevisions.length) {
        const ids = safeRevisions.map(({ id }) => id);
        const storageKeys = safeRevisions.flatMap(({ graphSnapshots }) => graphSnapshots.map(({ storageKey }) => storageKey));
        await prisma.$transaction(async (tx) => {
          if (storageKeys.length) await tx.workspaceSnapshotCleanupTask.create({ data: { storageKeys } });
          await tx.graphChange.deleteMany({ where: { revisionId: { in: ids } } });
          await tx.graphSnapshot.deleteMany({ where: { revisionId: { in: ids } } });
          const deleted = await tx.repositoryRevision.deleteMany({ where: { id: { in: ids }, ...(repository.currentRevisionId ? { id: { in: ids, not: repository.currentRevisionId } } : {}) } });
          revisionsDeleted += deleted.count;
          workspaceRevisionsDeleted += deleted.count;
          snapshotFilesQueued += storageKeys.length;
        });
      }
      const oldCommits = await prisma.commit.findMany({
        where: { repositoryId: repository.id, committedAt: { lt: cutoff }, ...(protectedShas.length ? { sha: { notIn: protectedShas } } : {}) },
        select: { id: true },
      });
      if (oldCommits.length) {
        const deleted = await prisma.commit.deleteMany({ where: { id: { in: oldCommits.map(({ id }) => id) } } });
        commitsDeleted += deleted.count;
        workspaceCommitsDeleted += deleted.count;
      }
    }
    const affectedCount = workspaceRevisionsDeleted + workspaceCommitsDeleted;
    if (affectedCount) {
      await prisma.workspaceAuditLog.create({
        data: { workspaceId: workspace.id, actorUserId: "system:index-retention", action: "HISTORY_RETENTION_APPLIED", affectedCount },
      });
    }
  }
  return { revisionsDeleted, commitsDeleted, snapshotFilesQueued };
}

export async function runIndexingMaintenance(): Promise<{
  headChecks: { checked: number; queued: number; rateLimited: number; skipped: number };
  jobs: { completed: number; retried: number; recovered: number; failed: number };
  retention: { revisionsDeleted: number; commitsDeleted: number; snapshotFilesQueued: number };
  snapshotCleanup: { processed: number; completed: number; pending: number };
  githubDisconnects: { processed: number; repositoriesDeleted: number; snapshotKeysQueued: number };
}> {
  const githubDisconnects = await processDueWorkspaceGitHubDisconnects();
  const recoveredJobs = await recoverStaleIndexJobs();
  const [headChecks, jobs, retention, snapshotCleanup] = await Promise.all([
    pollRepositoryHeads(),
    processQueuedIndexJobs(),
    enforceHistoryRetention(),
    processWorkspaceSnapshotCleanupTasks({ limit: 100 }),
  ]);
  return { headChecks, jobs: { ...jobs, recovered: recoveredJobs.retried, failed: jobs.failed + recoveredJobs.failed }, retention, snapshotCleanup, githubDisconnects };
}
