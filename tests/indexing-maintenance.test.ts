import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveEffectiveIndexingSettings } from "../src/lib/indexing/file-exclusions";
import {
  cleanupOrphanedTempCheckouts,
  isSafeToPruneRevision,
  processQueuedIndexJobs,
  protectedCommitShas,
  recoverStaleIndexJobs,
  runIndexingMaintenance,
  shouldRetryInterruptedIndexJob,
} from "../src/lib/services/indexing-maintenance-service";
import { POST as maintenancePost } from "../src/app/api/internal/indexing-maintenance/route";

describe("indexing settings precedence", () => {
  it("uses workspace defaults unless a repository override is non-null", () => {
    const workspace = { skipBuiltIns: true, exclusionPatterns: "*.generated.ts", autoIndexOnNewCommit: true };
    assert.deepEqual(resolveEffectiveIndexingSettings(workspace, {}), workspace);
    assert.deepEqual(resolveEffectiveIndexingSettings(workspace, {
      autoIndexOverride: false,
      exclusionPatternsOverride: "keep/**",
    }), {
      skipBuiltIns: true,
      exclusionPatterns: "keep/**",
      autoIndexOnNewCommit: false,
    });
    assert.deepEqual(resolveEffectiveIndexingSettings(workspace, { exclusionPatternsOverride: "" }).exclusionPatterns, "");
  });
});

describe("history retention safety", () => {
  const now = new Date("2026-12-18T00:00:00.000Z");
  const cutoff = new Date("2026-09-19T00:00:00.000Z");
  const oldRevision = { id: "rev-old", commitSha: "old-sha", committedAt: new Date("2026-08-01T00:00:00.000Z"), createdAt: now, hasInvestigations: false, hasEvidence: false };

  it("can prune an old, uncited non-HEAD revision", () => {
    assert.equal(isSafeToPruneRevision(oldRevision, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set() }), true);
  });

  it("preserves HEAD, cited revisions, evidence-linked revisions and saved commit references", () => {
    assert.equal(isSafeToPruneRevision(oldRevision, { cutoff, currentRevisionId: "rev-old", savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision({ ...oldRevision, hasInvestigations: true }, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision({ ...oldRevision, hasEvidence: true }, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision(oldRevision, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set(["old-sha"]) }), false);
  });

  it("protects the current HEAD commit from commit-history cleanup", () => {
    assert.deepEqual(protectedCommitShas(["cited-sha"], "head-sha"), new Set(["cited-sha", "head-sha"]));
    assert.deepEqual(protectedCommitShas([], null), new Set());
  });

  it("does not prune revisions inside the configured retention window", () => {
    assert.equal(isSafeToPruneRevision({ ...oldRevision, committedAt: new Date("2026-11-01T00:00:00.000Z") }, { cutoff, currentRevisionId: null, savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision({ ...oldRevision, committedAt: null, createdAt: new Date("2026-11-01T00:00:00.000Z") }, { cutoff, currentRevisionId: null, savedCommitShas: new Set() }), false);
  });
});

describe("durable index-job recovery", () => {
  it("retries interrupted work up to three attempts, then stops", () => {
    assert.equal(shouldRetryInterruptedIndexJob(1), true);
    assert.equal(shouldRetryInterruptedIndexJob(2), true);
    assert.equal(shouldRetryInterruptedIndexJob(3), false);
  });

  it("uses injected db for automatic reindex membership lookup when requestedByUserId is null", async () => {
    let findFirstCalled = false;
    let passedActorId: string | null = null;
    let jobConsumed = false;

    const fakeJob = {
      id: "job_auto_1",
      workspaceId: "ws_1",
      repositoryId: "repo_1",
      requestedByUserId: null,
      kind: "AUTO_UPDATE",
      status: "PENDING",
      requestedRef: null,
      cancelRequestedAt: null,
      attemptCount: 0,
      repository: {
        id: "repo_1",
        workspaceId: "ws_1",
        owner: "octocat",
        name: "hello-world",
        syncUserId: "sync_user_1",
      },
    };

    const fakeDb: Record<string, unknown> = {
      $queryRaw: async () => [{ id: "ws_1" }],
      $transaction: async <T>(fn: (tx: typeof fakeDb) => Promise<T>) => fn(fakeDb),
      workspaceMember: {
        findUnique: async () => ({ id: "mem_1", role: "OWNER" }),
        findFirst: async () => {
          findFirstCalled = true;
          return { userId: "admin_from_injected_db" };
        },
      },
      repositoryIndexJob: {
        findFirst: async () => (jobConsumed ? null : fakeJob),
        findUnique: async () => ({ ...fakeJob, status: jobConsumed ? "PROCESSING" : "PENDING" }),
        updateMany: async () => {
          jobConsumed = true;
          return { count: 1 };
        },
      },
    };

    const result = await processQueuedIndexJobs(1, {
      db: fakeDb as never,
      runIndex: async (actorUserId) => {
        passedActorId = actorUserId;
        return {
          status: "UNCHANGED",
          repositoryId: "repo_1",
          revision: {
            id: "rev_1",
            commitSha: "abcdef1234567890abcdef1234567890abcdef12",
            branch: "main",
            message: null,
            authorName: null,
            authorEmail: null,
            committedAt: null,
            indexingStatus: "READY",
            indexedAt: null,
          },
          diffSummary: { addedNodes: 0, modifiedNodes: 0, deletedNodes: 0, addedEdges: 0, modifiedEdges: 0, deletedEdges: 0, totalChanges: 0, hasChanges: false },
          snapshot: null,
          discoveredFileCount: 1,
          diagnosticCount: 0,
          truncated: false,
        };
      },
    });

    assert.equal(findFirstCalled, true);
    assert.equal(passedActorId, "admin_from_injected_db");
    assert.equal(result.completed, 1);
  });
});

describe("cleanupOrphanedTempCheckouts", () => {
  it("removes expired checkout and askpass directories while preserving fresh and unrelated directories", async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rt-cleanup-test-"));
    try {
      const now = new Date("2026-12-23T12:00:00.000Z");
      const staleTime = new Date(now.getTime() - 45 * 60 * 1000);
      const freshTime = new Date(now.getTime() - 5 * 60 * 1000);

      const staleCheckout = path.join(tempRoot, "repotapestry-checkout-stale");
      const staleAskpass = path.join(tempRoot, "repotapestry-askpass-stale");
      const freshCheckout = path.join(tempRoot, "repotapestry-checkout-fresh");
      const unrelatedDir = path.join(tempRoot, "other-app-temp");

      await Promise.all([
        fs.mkdir(staleCheckout),
        fs.mkdir(staleAskpass),
        fs.mkdir(freshCheckout),
        fs.mkdir(unrelatedDir),
      ]);
      await Promise.all([
        fs.utimes(staleCheckout, staleTime, staleTime),
        fs.utimes(staleAskpass, staleTime, staleTime),
        fs.utimes(freshCheckout, freshTime, freshTime),
        fs.utimes(unrelatedDir, staleTime, staleTime),
      ]);

      const result = await cleanupOrphanedTempCheckouts({
        tempRoot,
        staleAfterMs: 30 * 60 * 1000,
        now,
      });

      assert.deepEqual(result, { scanned: 3, removed: 2, skipped: 1, failed: 0 });
      await assert.rejects(fs.access(staleCheckout));
      await assert.rejects(fs.access(staleAskpass));
      await fs.access(freshCheckout);
      await fs.access(unrelatedDir);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("does not follow symlinks outside the temporary root", async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rt-cleanup-symlink-"));
    const outsideRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rt-cleanup-outside-"));
    try {
      const targetDir = path.join(outsideRoot, "protected-target");
      await fs.mkdir(targetDir);
      const symlinkPath = path.join(tempRoot, "repotapestry-checkout-symlink");
      await fs.symlink(targetDir, symlinkPath);

      const now = new Date(Date.now() + 60 * 60 * 1000);
      const result = await cleanupOrphanedTempCheckouts({
        tempRoot,
        staleAfterMs: 30 * 60 * 1000,
        now,
      });

      assert.deepEqual(result, { scanned: 1, removed: 0, skipped: 1, failed: 0 });
      await fs.access(targetDir);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
      await fs.rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it("handles already-removed directories and permission errors without throwing", async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rt-cleanup-errors-"));
    try {
      const now = new Date("2026-12-23T12:00:00.000Z");
      const staleTime = new Date(now.getTime() - 45 * 60 * 1000);
      const raceDir = path.join(tempRoot, "repotapestry-checkout-race");
      const lockedDir = path.join(tempRoot, "repotapestry-askpass-locked");
      await Promise.all([fs.mkdir(raceDir), fs.mkdir(lockedDir)]);
      await Promise.all([
        fs.utimes(raceDir, staleTime, staleTime),
        fs.utimes(lockedDir, staleTime, staleTime),
      ]);

      const result = await cleanupOrphanedTempCheckouts({
        tempRoot,
        staleAfterMs: 30 * 60 * 1000,
        now,
        removeDir: async (targetPath) => {
          if (targetPath === raceDir) {
            const err = new Error("missing") as NodeJS.ErrnoException;
            err.code = "ENOENT";
            throw err;
          }
          const err = new Error("denied") as NodeJS.ErrnoException;
          err.code = "EACCES";
          throw err;
        },
      });

      assert.deepEqual(result, { scanned: 2, removed: 0, skipped: 1, failed: 1 });
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("recoverStaleIndexJobs", () => {
  it("skips jobs with an active heartbeat and recovers stale jobs respecting retry attempts", async () => {
    const now = new Date("2026-12-23T12:00:00.000Z");
    const staleStartedAt = new Date(now.getTime() - 40 * 60 * 1000);
    const activeHeartbeat = new Date(now.getTime() - 60 * 1000);
    const staleHeartbeat = new Date(now.getTime() - 20 * 60 * 1000);

    const jobUpdates: Array<Record<string, unknown>> = [];
    const repoUpdates: Array<Record<string, unknown>> = [];

    const records = new Map([
      ["job_active", { id: "job_active", workspaceId: "ws_1", repositoryId: "repo_1", status: "PROCESSING", startedAt: staleStartedAt, attemptCount: 1, requestedByUserId: "u1", repository: { syncUserId: "u1", indexingHeartbeatAt: activeHeartbeat } }],
      ["job_retry", { id: "job_retry", workspaceId: "ws_1", repositoryId: "repo_2", status: "PROCESSING", startedAt: staleStartedAt, attemptCount: 1, requestedByUserId: "u1", repository: { syncUserId: "u1", indexingHeartbeatAt: staleHeartbeat } }],
      ["job_terminal", { id: "job_terminal", workspaceId: "ws_1", repositoryId: "repo_3", status: "PROCESSING", startedAt: staleStartedAt, attemptCount: 3, requestedByUserId: "u1", repository: { syncUserId: "u1", indexingHeartbeatAt: null } }],
    ]);

    const fakeDb = {
      repositoryIndexJob: {
        findMany: async () => [...records.values()].map(({ id, workspaceId }) => ({ id, workspaceId })),
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(fakeTx),
    };

    const fakeTx = {
      $queryRaw: async () => [{ id: "ws_1" }],
      repositoryIndexJob: {
        findUnique: async ({ where }: { where: { id: string } }) => records.get(where.id) ?? null,
        updateMany: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          jobUpdates.push({ id: where.id, ...data });
          return { count: 1 };
        },
      },
      workspaceMember: {
        findUnique: async () => ({ id: "mem_1", role: "ADMIN" }),
      },
      repository: {
        updateMany: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          repoUpdates.push({ id: where.id, ...data });
          return { count: 1 };
        },
      },
    };

    const result = await recoverStaleIndexJobs(fakeDb as never, { now });
    assert.deepEqual(result, { retried: 1, failed: 1 });
    assert.equal(jobUpdates.length, 2);
    assert.equal(jobUpdates[0]?.id, "job_retry");
    assert.equal(jobUpdates[0]?.status, "PENDING");
    assert.equal(jobUpdates[1]?.id, "job_terminal");
    assert.equal(jobUpdates[1]?.status, "FAILED");
    assert.deepEqual(repoUpdates, [
      { id: "repo_2", indexingStatus: "PENDING", indexingHeartbeatAt: null },
      { id: "repo_3", indexingStatus: "FAILED", indexingHeartbeatAt: null },
    ]);
  });
});

describe("runIndexingMaintenance & maintenance endpoint", () => {
  it("continues processing jobs even if temporary checkout cleanup throws", async () => {
    let processJobsCalled = false;
    const result = await runIndexingMaintenance({
      cleanupTempDirs: async () => {
        throw new Error("disk error");
      },
      processDisconnects: async () => ({ processed: 0, repositoriesDeleted: 0, snapshotKeysQueued: 0 }),
      recoverJobs: async () => ({ retried: 0, failed: 0 }),
      pollHeads: async () => ({ checked: 0, queued: 0, rateLimited: 0, skipped: 0 }),
      processJobs: async () => {
        processJobsCalled = true;
        return { completed: 1, retried: 0, failed: 0, cancelled: 0 };
      },
      enforceRetention: async () => ({ revisionsDeleted: 0, commitsDeleted: 0, snapshotFilesQueued: 0 }),
      processSnapshotCleanup: async () => ({ processed: 0, completed: 0, pending: 0 }),
    });

    assert.equal(processJobsCalled, true);
    assert.equal(result.tempCleanup.failed, 1);
    assert.equal(result.jobs.completed, 1);
  });

  it("rejects unauthenticated requests to POST /api/internal/indexing-maintenance with 404", async () => {
    const previous = process.env.INDEXING_MAINTENANCE_SECRET;
    process.env.INDEXING_MAINTENANCE_SECRET = "test-maintenance-secret-with-32-chars!!";
    try {
      const missingRes = await maintenancePost(new Request("http://127.0.0.1/api/internal/indexing-maintenance", { method: "POST" }));
      assert.equal(missingRes.status, 404);

      const wrongRes = await maintenancePost(new Request("http://127.0.0.1/api/internal/indexing-maintenance", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret-value-with-32-characters!!" },
      }));
      assert.equal(wrongRes.status, 404);
    } finally {
      if (previous === undefined) delete process.env.INDEXING_MAINTENANCE_SECRET;
      else process.env.INDEXING_MAINTENANCE_SECRET = previous;
    }
  });
});
