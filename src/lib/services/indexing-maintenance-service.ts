import "server-only";
import { prisma } from "@/lib/prisma";
import { getGitHubBranchHead } from "@/lib/integrations/github-head";
import { resolveEffectiveIndexingSettings } from "@/lib/indexing/file-exclusions";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import { processWorkspaceSnapshotCleanupTasks } from "@/lib/services/workspace-settings-service";
import { indexWorkspaceRepository } from "@/lib/services/indexing-service";
import { queueAutomaticIndexJob } from "@/lib/services/indexing-settings-service";
import { ServiceError } from "@/lib/services/errors";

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
      await prisma.repository.update({
        where: { id_workspaceId: { id: repository.id, workspaceId: repository.workspaceId } },
        data: {
          headEtag: result.etag,
          ...(result.notModified ? {} : { lastCheckedHeadSha: result.sha }),
          lastHeadCheckAt: new Date(),
        },
      });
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
      await prisma.repository.update({
        where: { id_workspaceId: { id: repository.id, workspaceId: repository.workspaceId } },
        data: { lastHeadCheckAt: new Date() },
      }).catch(() => undefined);
    }
  });
  void outcomes;
  return { checked, queued, rateLimited, skipped };
}

async function processQueuedIndexJobs(limit = MAX_JOBS_PER_RUN): Promise<{ completed: number; retried: number; failed: number }> {
  let completed = 0;
  let retried = 0;
  let failed = 0;
  for (let i = 0; i < limit; i += 1) {
    const job = await prisma.repositoryIndexJob.findFirst({
      where: { status: "PENDING", availableAt: { lte: new Date() } },
      orderBy: { createdAt: "asc" },
      include: { repository: true },
    });
    if (!job) break;
    const claimed = await prisma.repositoryIndexJob.updateMany({
      where: { id: job.id, status: "PENDING" },
      data: { status: "PROCESSING", startedAt: new Date(), attemptCount: { increment: 1 } },
    });
    if (!claimed.count) continue;

    const repository = job.repository;
    const syncUserId = repository.syncUserId ?? job.requestedByUserId;
    try {
      if (!syncUserId) throw new ServiceError("BAD_REQUEST", 400, "No GitHub OAuth account is assigned to this repository.");
      const syncMembership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: syncUserId } }, select: { id: true } });
      if (!syncMembership) throw new ServiceError("FORBIDDEN", 403, "The assigned GitHub account is no longer a workspace member.");

      let actorUserId = job.requestedByUserId;
      if (!actorUserId) {
        const administrator = await prisma.workspaceMember.findFirst({ where: { workspaceId: job.workspaceId, role: { in: ["OWNER", "ADMIN"] } }, orderBy: { createdAt: "asc" }, select: { userId: true } });
        actorUserId = administrator?.userId ?? null;
      }
      if (!actorUserId) throw new ServiceError("FORBIDDEN", 403, "No workspace administrator is available to run indexing.");

      await indexWorkspaceRepository(actorUserId, job.workspaceId, repository.id, {}, {
        checkoutSource: { type: "github", owner: repository.owner, name: repository.name, userId: syncUserId },
        forceReindex: job.kind === "WORKSPACE_REINDEX",
      });
      await prisma.repositoryIndexJob.update({ where: { id: job.id }, data: { status: "COMPLETED", completedAt: new Date(), lastError: null } });
      completed += 1;
    } catch (error) {
      const retryable = error instanceof ServiceError && (error.statusCode === 429 || error.statusCode >= 500);
      const attemptNumber = job.attemptCount + 1;
      const canRetry = retryable && attemptNumber < MAX_INDEX_JOB_ATTEMPTS;
      await prisma.repositoryIndexJob.update({
        where: { id: job.id },
        data: canRetry
          ? { status: "PENDING", availableAt: new Date(Date.now() + 60_000 * attemptNumber), startedAt: null, lastError: "Indexing will retry after a temporary service error." }
          : { status: "FAILED", completedAt: new Date(), lastError: error instanceof ServiceError ? error.message.slice(0, 240) : "Indexing failed." },
      });
      if (canRetry) retried += 1; else failed += 1;
    }
  }
  return { completed, retried, failed };
}

async function recoverStaleIndexJobs(): Promise<{ retried: number; failed: number }> {
  const staleBefore = new Date(Date.now() - STALE_INDEX_JOB_MS);
  const staleJobs = await prisma.repositoryIndexJob.findMany({
    where: { status: "PROCESSING", startedAt: { lt: staleBefore } },
    take: 50,
    orderBy: { startedAt: "asc" },
    select: { id: true, attemptCount: true },
  });
  let retried = 0;
  let failed = 0;
  for (const job of staleJobs) {
    const shouldRetry = shouldRetryInterruptedIndexJob(job.attemptCount);
    const updated = await prisma.repositoryIndexJob.updateMany({
      where: { id: job.id, status: "PROCESSING", startedAt: { lt: staleBefore } },
      data: shouldRetry
        ? { status: "PENDING", availableAt: new Date(), startedAt: null, lastError: "Indexing will retry after an interrupted worker run." }
        : { status: "FAILED", completedAt: new Date(), lastError: "Indexing stopped before the worker completed." },
    });
    if (updated.count) {
      if (shouldRetry) retried += 1;
      else failed += 1;
    }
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
}> {
  const recoveredJobs = await recoverStaleIndexJobs();
  const [headChecks, jobs, retention, snapshotCleanup] = await Promise.all([
    pollRepositoryHeads(),
    processQueuedIndexJobs(),
    enforceHistoryRetention(),
    processWorkspaceSnapshotCleanupTasks({ limit: 100 }),
  ]);
  return { headChecks, jobs: { ...jobs, recovered: recoveredJobs.retried, failed: jobs.failed + recoveredJobs.failed }, retention, snapshotCleanup };
}
