import "server-only";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { getGitHubBranchHead } from "@/lib/integrations/github-head";
import { resolveEffectiveIndexingSettings } from "@/lib/indexing/file-exclusions";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import { processWorkspaceSnapshotCleanupTasks } from "@/lib/services/workspace-settings-service";
import { processDueWorkspaceGitHubDisconnects } from "@/lib/services/github-disconnect-service";
import { indexWorkspaceRepository } from "@/lib/services/indexing-service";
import { queueAutomaticIndexJob } from "@/lib/services/indexing-settings-service";
import { isCancellationError, ServiceError } from "@/lib/services/errors";
import { lockWorkspaceForMutation } from "@/lib/services/workspace-service";
import { can, type SettingsRole } from "@/lib/settings/permissions";

const MAX_HEAD_CHECKS_PER_RUN = 100;
const MAX_JOBS_PER_RUN = 12;
const MAX_RETENTION_WORKSPACES_PER_RUN = 25;
const MAX_INDEX_JOB_ATTEMPTS = 3;
const STALE_INDEX_JOB_MS = 30 * 60 * 1000;
// Matches DEFAULT_STALE_LOCK_MS in indexing-service.ts so long-running jobs with
// an active 15s heartbeat are not falsely recovered at the 30-minute boundary.
const ACTIVE_HEARTBEAT_WINDOW_MS = 5 * 60 * 1000;
const ORPHANED_TEMP_PREFIXES = ["repotapestry-checkout-", "repotapestry-askpass-"] as const;
const JOB_CANCEL_POLL_INTERVAL_MS = 2_500;
const PROGRESS_UPDATE_MIN_INTERVAL_MS = 500;

let activeLocalWorkerPromise: Promise<void> | null = null;

function mapProgressStageToPhase(
  stage: "cloning" | "checkout_complete" | "discovering" | "parsing" | "persisting",
): "CLONING" | "DISCOVERING" | "PARSING" | "PERSISTING" {
  if (stage === "cloning") return "CLONING";
  if (stage === "parsing") return "PARSING";
  if (stage === "persisting") return "PERSISTING";
  return "DISCOVERING";
}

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
): Promise<{ completed: number; retried: number; failed: number; cancelled: number }> {
  const db = dependencies.db ?? prisma;
  const runIndex = dependencies.runIndex ?? indexWorkspaceRepository;
  let completed = 0;
  let retried = 0;
  let failed = 0;
  let cancelled = 0;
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
          requestedRef: true,
          cancelRequestedAt: true,
          requestedByUserId: true,
          repository: { select: { id: true, workspaceId: true, owner: true, name: true, visibility: true, syncUserId: true } },
        },
      });
      if (!current || current.status !== "PENDING") {
        return { claimed: false, failed: false, cancelled: false, repository: null, syncUserId: null, requestedRef: null };
      }
      if (current.cancelRequestedAt) {
        const cancelledJob = await tx.repositoryIndexJob.updateMany({
          where: { id: current.id, workspaceId: job.workspaceId, status: "PENDING" },
          data: { status: "CANCELLED", phase: "CANCELLED", completedAt: new Date(), lastError: null },
        });
        return { claimed: false, failed: false, cancelled: cancelledJob.count > 0, repository: null, syncUserId: null, requestedRef: null };
      }
      const requester = current.requestedByUserId
        ? await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: current.requestedByUserId } },
            select: { role: true },
          })
        : null;
      const syncUserId = current.repository.syncUserId ?? null;
      const syncMembership = syncUserId
        ? await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: syncUserId } },
            select: { id: true },
          })
        : null;
      const requesterCanIndex = current.requestedByUserId === null || (requester !== null && can(requester.role as SettingsRole, "INDEX_REPOSITORIES"));
      const syncAuthorized = syncUserId !== null
        ? syncMembership !== null
        : current.repository.visibility === "PUBLIC";
      if (!requesterCanIndex || !syncAuthorized) {
        const failedJob = await tx.repositoryIndexJob.updateMany({
          where: { id: current.id, workspaceId: job.workspaceId, status: "PENDING" },
          data: { status: "FAILED", phase: "FAILED", completedAt: new Date(), lastError: "The requesting member or assigned GitHub account no longer has workspace access." },
        });
        return { claimed: false, failed: failedJob.count > 0, cancelled: false, repository: null, syncUserId: null, requestedRef: null };
      }
      const result = await tx.repositoryIndexJob.updateMany({
        where: { id: job.id, workspaceId: job.workspaceId, status: "PENDING" },
        data: { status: "PROCESSING", phase: "VALIDATING", startedAt: new Date(), attemptCount: { increment: 1 } },
      });
      return { claimed: result.count > 0, failed: false, cancelled: false, repository: current.repository, syncUserId, requestedRef: current.requestedRef };
    }).catch((error: unknown) => {
      // Workspace deletion cascades the queued job. A worker that selected it
      // just before deletion should treat that as a stale queue item.
      if (error instanceof ServiceError && error.statusCode === 404) {
        return { claimed: false, failed: false, cancelled: false, repository: null, syncUserId: null, requestedRef: null };
      }
      throw error;
    });
    if (claim.cancelled) { cancelled += 1; continue; }
    if (claim.failed) { failed += 1; continue; }
    if (!claim.claimed || !claim.repository) continue;

    const repository = claim.repository;
    const syncUserId = claim.syncUserId;
    const abortController = new AbortController();
    let cancelPollInFlight = false;
    const cancelPollTimer = setInterval(() => {
      if (cancelPollInFlight || abortController.signal.aborted) return;
      cancelPollInFlight = true;
      void db.repositoryIndexJob
        .findUnique({
          where: { id: job.id },
          select: { status: true, cancelRequestedAt: true },
        })
        .then((row) => {
          if (!row || row.status !== "PROCESSING" || row.cancelRequestedAt !== null) {
            abortController.abort();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          cancelPollInFlight = false;
        });
    }, JOB_CANCEL_POLL_INTERVAL_MS);
    cancelPollTimer.unref?.();

    let lastPhase: "VALIDATING" | "CLONING" | "DISCOVERING" | "PARSING" | "PERSISTING" = "VALIDATING";
    let lastProgressWriteAt = 0;

    try {
      let actorUserId = job.requestedByUserId;
      if (!actorUserId) {
        const administrator = await db.workspaceMember.findFirst({ where: { workspaceId: job.workspaceId, role: { in: ["OWNER", "ADMIN"] } }, orderBy: { createdAt: "asc" }, select: { userId: true } });
        actorUserId = administrator?.userId ?? null;
      }
      if (!actorUserId) throw new ServiceError("FORBIDDEN", 403, "No workspace administrator is available to run indexing.");

      const indexResult = await runIndex(
        actorUserId,
        job.workspaceId,
        repository.id,
        claim.requestedRef ? { ref: claim.requestedRef } : {},
        {
          checkoutSource: { type: "github", owner: repository.owner, name: repository.name, userId: syncUserId },
          forceReindex: job.kind === "WORKSPACE_REINDEX",
          signal: abortController.signal,
          onProgress: (progress) => {
            const nextPhase = mapProgressStageToPhase(progress.stage);
            const now = Date.now();
            const phaseChanged = nextPhase !== lastPhase;
            if (!phaseChanged && now - lastProgressWriteAt < PROGRESS_UPDATE_MIN_INTERVAL_MS) {
              return;
            }
            lastPhase = nextPhase;
            lastProgressWriteAt = now;
            void db.repositoryIndexJob
              .updateMany({
                where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING" },
                data: {
                  phase: nextPhase,
                  ...(progress.discovery
                    ? {
                        processedFiles: progress.discovery.discoveredFiles,
                        skippedFilesCount: progress.discovery.skippedFiles,
                      }
                    : {}),
                },
              })
              .catch(() => undefined);
          },
        },
      );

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
            data: { status: "FAILED", phase: "FAILED", completedAt: new Date(), lastError: "The requesting member or assigned GitHub account no longer has workspace access." },
          });
          return "failed" as const;
        }
        const updated = await tx.repositoryIndexJob.updateMany({
          where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING" },
          data: {
            status: "COMPLETED",
            phase: "COMPLETED",
            completedAt: new Date(),
            lastError: null,
            ...(indexResult
              ? {
                  processedFiles: indexResult.discoveredFileCount,
                  totalFiles: indexResult.discoveredFileCount,
                  ...(indexResult.skippedFileCount !== undefined
                    ? { skippedFilesCount: indexResult.skippedFileCount }
                    : {}),
                  truncated: indexResult.truncated,
                  commitSha: indexResult.revision.commitSha,
                }
              : {}),
          },
        });
        return updated.count ? "completed" as const : "gone" as const;
      }).catch((error: unknown) => {
        if (error instanceof ServiceError && error.statusCode === 404) return "gone" as const;
        throw error;
      });
      if (finalStatus === "completed") completed += 1;
      else if (finalStatus === "failed") failed += 1;
    } catch (error) {
      if (isCancellationError(error) || abortController.signal.aborted) {
        const cancelOutcome = await db.$transaction(async (tx) => {
          await lockWorkspaceForMutation(tx, job.workspaceId);
          const updated = await tx.repositoryIndexJob.updateMany({
            where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING" },
            data: { status: "CANCELLED", phase: "CANCELLED", completedAt: new Date(), lastError: null },
          });
          return updated.count > 0;
        }).catch((cancelErr: unknown) => {
          if (cancelErr instanceof ServiceError && cancelErr.statusCode === 404) return false;
          throw cancelErr;
        });
        if (cancelOutcome) cancelled += 1;
        continue;
      }

      const retryable = error instanceof ServiceError && (error.statusCode === 429 || error.statusCode >= 500);
      const attemptNumber = job.attemptCount + 1;
      const canRetry = retryable && attemptNumber < MAX_INDEX_JOB_ATTEMPTS;
      console.warn("[indexing-worker] job failed", {
        jobId: job.id,
        repositoryId: job.repositoryId,
        workspaceId: job.workspaceId,
        attempt: attemptNumber,
        statusCode: error instanceof ServiceError ? error.statusCode : 500,
        code: error instanceof ServiceError ? error.code : "INTERNAL_ERROR",
        retryable: canRetry,
      });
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
            ? { status: "PENDING", phase: "QUEUED", availableAt: new Date(Date.now() + 60_000 * attemptNumber), startedAt: null, lastError: "Indexing will retry after a temporary service error." }
            : { status: "FAILED", phase: "FAILED", completedAt: new Date(), lastError: requesterCanIndex && currentSyncMembership ? (error instanceof ServiceError ? error.message.slice(0, 240) : "Indexing failed.") : "The requesting member or assigned GitHub account no longer has workspace access." },
        });
        return updated.count ? (mayRetry ? "retried" as const : "failed" as const) : "gone" as const;
      }).catch((statusError: unknown) => {
        if (statusError instanceof ServiceError && statusError.statusCode === 404) return "gone" as const;
        console.warn("[indexing-worker] failed to persist job error state", {
          jobId: job.id,
          repositoryId: job.repositoryId,
          code: statusError instanceof ServiceError ? statusError.code : "UNKNOWN",
        });
        return "gone" as const;
      });
      if (failureStatus === "retried") retried += 1;
      else if (failureStatus === "failed") failed += 1;
    } finally {
      clearInterval(cancelPollTimer);
    }
  }
  return { completed, retried, failed, cancelled };
}

/**
 * Best-effort single-flight local worker trigger for persistent Node runtimes
 * (e.g. `next dev` / `next start`). Production deployments should still schedule
 * `POST /api/internal/indexing-maintenance` externally as the authoritative worker.
 */
export function triggerLocalIndexWorker(): void {
  if (process.env.ENABLE_INLINE_INDEX_WORKER === "false") {
    return;
  }
  if (activeLocalWorkerPromise) {
    return;
  }
  activeLocalWorkerPromise = (async () => {
    try {
      while (true) {
        const result = await processQueuedIndexJobs(MAX_JOBS_PER_RUN);
        const handled = result.completed + result.retried + result.failed + result.cancelled;
        if (handled === 0) break;
      }
    } catch {
      // Errors are persisted on the RepositoryIndexJob row; recoverStaleIndexJobs handles crashes.
    } finally {
      activeLocalWorkerPromise = null;
    }
  })();
}

export interface TempCheckoutCleanupResult {
  readonly scanned: number;
  readonly removed: number;
  readonly skipped: number;
  readonly failed: number;
}

export async function cleanupOrphanedTempCheckouts(options?: {
  readonly tempRoot?: string;
  readonly staleAfterMs?: number;
  readonly now?: Date;
  readonly removeDir?: (targetPath: string) => Promise<void>;
}): Promise<TempCheckoutCleanupResult> {
  const tempRoot = path.resolve(options?.tempRoot ?? os.tmpdir());
  const staleAfterMs = options?.staleAfterMs ?? STALE_INDEX_JOB_MS;
  const nowMs = (options?.now ?? new Date()).getTime();
  const cutoffMs = nowMs - staleAfterMs;
  const removeDir = options?.removeDir ?? ((targetPath: string) => fs.rm(targetPath, { recursive: true, force: true }));

  let entries;
  try {
    entries = await fs.readdir(tempRoot, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { scanned: 0, removed: 0, skipped: 0, failed: 0 };
    }
    console.warn("[indexing-maintenance] failed to read temporary directory root", { code: code ?? "UNKNOWN" });
    return { scanned: 0, removed: 0, skipped: 0, failed: 1 };
  }

  let scanned = 0;
  let removed = 0;
  let skipped = 0;
  let failed = 0;

  for (const entry of entries) {
    if (!ORPHANED_TEMP_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) {
      continue;
    }
    scanned += 1;
    const targetPath = path.resolve(tempRoot, entry.name);
    if (!targetPath.startsWith(`${tempRoot}${path.sep}`)) {
      skipped += 1;
      continue;
    }

    let stat;
    try {
      stat = await fs.lstat(targetPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        skipped += 1;
        continue;
      }
      console.warn("[indexing-maintenance] failed to stat orphaned temp directory", {
        name: entry.name,
        code: code ?? "UNKNOWN",
      });
      failed += 1;
      continue;
    }

    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      skipped += 1;
      continue;
    }

    if (stat.mtimeMs >= cutoffMs) {
      skipped += 1;
      continue;
    }

    try {
      await removeDir(targetPath);
      removed += 1;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        skipped += 1;
        continue;
      }
      console.warn("[indexing-maintenance] failed to remove orphaned temp directory", {
        name: entry.name,
        code: code ?? "UNKNOWN",
      });
      failed += 1;
    }
  }

  return { scanned, removed, skipped, failed };
}

export async function recoverStaleIndexJobs(
  db: typeof prisma = prisma,
  options?: {
    readonly staleAfterMs?: number;
    readonly heartbeatWindowMs?: number;
    readonly now?: Date;
  },
): Promise<{ retried: number; failed: number }> {
  const nowMs = (options?.now ?? new Date()).getTime();
  const staleBefore = new Date(nowMs - (options?.staleAfterMs ?? STALE_INDEX_JOB_MS));
  const activeHeartbeatCutoff = new Date(nowMs - (options?.heartbeatWindowMs ?? ACTIVE_HEARTBEAT_WINDOW_MS));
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
          repositoryId: true,
          status: true,
          startedAt: true,
          attemptCount: true,
          requestedByUserId: true,
          repository: { select: { visibility: true, syncUserId: true, indexingHeartbeatAt: true } },
        },
      });
      if (!current || current.status !== "PROCESSING" || !current.startedAt || current.startedAt >= staleBefore) return null;
      if (current.repository.indexingHeartbeatAt && current.repository.indexingHeartbeatAt >= activeHeartbeatCutoff) {
        return null;
      }

      const requester = current.requestedByUserId
        ? await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: current.requestedByUserId } },
            select: { role: true },
          })
        : null;
      const syncUserId = current.repository.syncUserId ?? null;
      const syncMembership = syncUserId
        ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: syncUserId } }, select: { id: true } })
        : null;
      const requesterCanIndex = current.requestedByUserId === null || (requester !== null && can(requester.role as SettingsRole, "INDEX_REPOSITORIES"));
      const syncAuthorized = syncUserId !== null
        ? syncMembership !== null
        : current.repository.visibility === "PUBLIC";
      const stillAuthorized = requesterCanIndex && syncAuthorized;
      const shouldRetry = stillAuthorized && shouldRetryInterruptedIndexJob(current.attemptCount);
      const updated = await tx.repositoryIndexJob.updateMany({
        where: { id: job.id, workspaceId: job.workspaceId, status: "PROCESSING", startedAt: { lt: staleBefore } },
        data: shouldRetry
          ? { status: "PENDING", phase: "QUEUED", availableAt: new Date(nowMs), startedAt: null, lastError: "Indexing will retry after an interrupted worker run." }
          : {
              status: "FAILED",
              phase: "FAILED",
              completedAt: new Date(nowMs),
              lastError: stillAuthorized
                ? "Indexing stopped before the worker completed."
                : "The requesting member or assigned GitHub account no longer has workspace access.",
            },
      });
      if (updated.count) {
        await tx.repository.updateMany({
          where: { id: current.repositoryId, workspaceId: job.workspaceId, indexingStatus: "INDEXING" },
          data: { indexingStatus: shouldRetry ? "PENDING" : "FAILED", indexingHeartbeatAt: null },
        });
      }
      return updated.count ? (shouldRetry ? "retried" as const : "failed" as const) : null;
    }).catch((error: unknown) => {
      if (error instanceof ServiceError && error.statusCode === 404) return null;
      console.warn("[indexing-maintenance] failed to recover stale index job", {
        jobId: job.id,
        workspaceId: job.workspaceId,
        code: error instanceof ServiceError ? error.code : "UNKNOWN",
      });
      return null;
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

export async function runIndexingMaintenance(dependencies?: {
  readonly cleanupTempDirs?: () => Promise<TempCheckoutCleanupResult>;
  readonly processDisconnects?: typeof processDueWorkspaceGitHubDisconnects;
  readonly recoverJobs?: () => Promise<{ retried: number; failed: number }>;
  readonly pollHeads?: typeof pollRepositoryHeads;
  readonly processJobs?: () => Promise<{ completed: number; retried: number; failed: number; cancelled: number }>;
  readonly enforceRetention?: typeof enforceHistoryRetention;
  readonly processSnapshotCleanup?: typeof processWorkspaceSnapshotCleanupTasks;
}): Promise<{
  headChecks: { checked: number; queued: number; rateLimited: number; skipped: number };
  jobs: { completed: number; retried: number; recovered: number; failed: number; cancelled: number };
  retention: { revisionsDeleted: number; commitsDeleted: number; snapshotFilesQueued: number };
  snapshotCleanup: { processed: number; completed: number; pending: number };
  githubDisconnects: { processed: number; repositoriesDeleted: number; snapshotKeysQueued: number };
  tempCleanup: TempCheckoutCleanupResult;
}> {
  const cleanupTempDirs = dependencies?.cleanupTempDirs ?? (() => cleanupOrphanedTempCheckouts());
  const tempCleanup = await cleanupTempDirs().catch((error: unknown) => {
    console.warn("[indexing-maintenance] orphaned temp checkout cleanup threw unexpectedly", {
      code: (error as NodeJS.ErrnoException | undefined)?.code ?? "UNKNOWN",
    });
    return { scanned: 0, removed: 0, skipped: 0, failed: 1 };
  });

  const githubDisconnects = await (dependencies?.processDisconnects ?? processDueWorkspaceGitHubDisconnects)();
  const recoveredJobs = await (dependencies?.recoverJobs ?? (() => recoverStaleIndexJobs()))();
  const [headChecks, jobs, retention, snapshotCleanup] = await Promise.all([
    (dependencies?.pollHeads ?? pollRepositoryHeads)(),
    (dependencies?.processJobs ?? (() => processQueuedIndexJobs()))(),
    (dependencies?.enforceRetention ?? enforceHistoryRetention)(),
    (dependencies?.processSnapshotCleanup ?? processWorkspaceSnapshotCleanupTasks)({ limit: 100 }),
  ]);
  return {
    headChecks,
    jobs: { ...jobs, recovered: recoveredJobs.retried, failed: jobs.failed + recoveredJobs.failed },
    retention,
    snapshotCleanup,
    githubDisconnects,
    tempCleanup,
  };
}
