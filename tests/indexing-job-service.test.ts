import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import {
  cancelRepositoryIndexJob,
  enqueueManualIndexJob,
  getRepositoryIndexJob,
} from "../src/lib/services/indexing-job-service";
import type { PrismaExecutor } from "../src/lib/services/workspace-service";

function createInMemoryJobDb(options: {
  role?: "OWNER" | "ADMIN" | "MEMBER" | null;
  visibility?: "PUBLIC" | "PRIVATE";
  syncUserId?: string | null;
  indexingStatus?: "PENDING" | "INDEXING" | "READY" | "FAILED";
  jobs?: Array<{
    id: string;
    workspaceId: string;
    repositoryId: string;
    requestedByUserId: string | null;
    kind: "MANUAL" | "WORKSPACE_REINDEX" | "AUTO_UPDATE";
    status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" | "CANCELLED";
    phase:
      | "QUEUED"
      | "VALIDATING"
      | "CLONING"
      | "DISCOVERING"
      | "PARSING"
      | "PERSISTING"
      | "COMPLETED"
      | "FAILED"
      | "CANCELLED";
    requestedRef: string | null;
    totalFiles: number | null;
    processedFiles: number;
    skippedFilesCount: number;
    truncated: boolean;
    commitSha: string | null;
    cancelRequestedAt: Date | null;
    attemptCount: number;
    availableAt: Date;
    startedAt: Date | null;
    completedAt: Date | null;
    lastError: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>;
} = {}) {
  const now = new Date();
  const state = {
    role: options.role === undefined ? "OWNER" : options.role,
    visibility: options.visibility ?? "PUBLIC",
    indexingStatus: options.indexingStatus ?? "PENDING",
    syncUserId: options.syncUserId === undefined ? "user_1" : options.syncUserId,
    repositorySelect: undefined as Record<string, boolean> | undefined,
    jobs: [...(options.jobs ?? [])],
  };

  const db: Record<string, unknown> = {
    $queryRaw: async () => [{ id: "ws_1" }],
    workspaceMember: {
      findUnique: async () => (state.role ? { role: state.role } : null),
    },
    repository: {
      findUnique: async ({ select }: { select?: Record<string, boolean> }) => {
        state.repositorySelect = select;
        return {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "octocat",
          name: "hello-world",
          fullName: "octocat/hello-world",
          externalId: "1296269",
          visibility: state.visibility,
          indexingStatus: state.indexingStatus,
          syncUserId: state.syncUserId,
        };
      },
      update: async ({ data }: { data: { syncUserId?: string } }) => {
        if (data.syncUserId !== undefined) state.syncUserId = data.syncUserId;
        return {};
      },
    },
    repositoryIndexJob: {
      findFirst: async ({ where }: { where: { id?: string; status?: { in?: string[] } } }) => {
        const matches = state.jobs.filter((job) => {
          if (where.id && job.id !== where.id) return false;
          if (where.status?.in && !where.status.in.includes(job.status)) return false;
          return true;
        });
        return matches.at(-1) ?? null;
      },
      create: async ({
        data,
      }: {
        data: {
          workspaceId: string;
          repositoryId: string;
          requestedByUserId: string | null;
          kind: "MANUAL";
          status: "PENDING";
          phase: "QUEUED";
          requestedRef: string | null;
        };
      }) => {
        const job = {
          id: `job_${state.jobs.length + 1}`,
          workspaceId: data.workspaceId,
          repositoryId: data.repositoryId,
          requestedByUserId: data.requestedByUserId,
          batchId: null,
          kind: data.kind,
          status: data.status,
          phase: data.phase,
          requestedRef: data.requestedRef,
          totalFiles: null,
          processedFiles: 0,
          skippedFilesCount: 0,
          truncated: false,
          commitSha: null,
          cancelRequestedAt: null,
          attemptCount: 0,
          availableAt: now,
          startedAt: null,
          completedAt: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        state.jobs.push(job);
        return job;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const job = state.jobs.find((item) => item.id === where.id);
        if (!job) throw new Error("not found");
        Object.assign(job, data, { updatedAt: new Date() });
        return job;
      },
    },
    $transaction: async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
  };

  return { db: db as unknown as PrismaExecutor, state };
}

describe("indexing-job-service", () => {
  it("enqueues a MANUAL job and deduplicates active jobs", async () => {
    const { db } = createInMemoryJobDb();
    const first = await enqueueManualIndexJob("user_1", "ws_1", "repo_1", { ref: "main" }, db);
    assert.equal(first.deduplicated, false);
    assert.equal(first.job.kind, "MANUAL");
    assert.equal(first.job.status, "PENDING");
    assert.equal(first.job.phase, "QUEUED");
    assert.equal(first.job.requestedRef, "main");

    const second = await enqueueManualIndexJob("user_1", "ws_1", "repo_1", { ref: "main" }, db);
    assert.equal(second.deduplicated, true);
    assert.equal(second.job.id, first.job.id);
  });

  it("rejects MEMBER or non-PUBLIC repositories when enqueueing", async () => {
    const memberDb = createInMemoryJobDb({ role: "MEMBER" }).db;
    await assert.rejects(
      () => enqueueManualIndexJob("user_1", "ws_1", "repo_1", {}, memberDb),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );

    const privateDb = createInMemoryJobDb({ visibility: "PRIVATE", syncUserId: null }).db;
    await assert.rejects(
      () => enqueueManualIndexJob("user_1", "ws_1", "repo_1", {}, privateDb),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );
  });

  it("cancels PENDING jobs immediately and marks PROCESSING jobs with cancelRequestedAt", async () => {
    const { db } = createInMemoryJobDb();
    const enqueued = await enqueueManualIndexJob("user_1", "ws_1", "repo_1", {}, db);
    const cancelledPending = await cancelRepositoryIndexJob(
      "user_1",
      "ws_1",
      "repo_1",
      enqueued.job.id,
      db,
    );
    assert.equal(cancelledPending.status, "CANCELLED");
    assert.equal(cancelledPending.phase, "CANCELLED");
    assert.ok(cancelledPending.cancelRequestedAt);

    await assert.rejects(
      () =>
        cancelRepositoryIndexJob("user_1", "ws_1", "repo_1", enqueued.job.id, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 409,
    );

    const { db: procDb, state } = createInMemoryJobDb();
    const procJob = await enqueueManualIndexJob("user_1", "ws_1", "repo_1", {}, procDb);
    state.jobs[0]!.status = "PROCESSING";
    state.jobs[0]!.phase = "CLONING";
    const cancellingProc = await cancelRepositoryIndexJob(
      "user_1",
      "ws_1",
      "repo_1",
      procJob.job.id,
      procDb,
    );
    assert.equal(cancellingProc.status, "PROCESSING");
    assert.ok(cancellingProc.cancelRequestedAt);
  });

  it("enforces per-user GitHub read access in getRepositoryIndexJob", async () => {
    const { db } = createInMemoryJobDb();
    const enqueued = await enqueueManualIndexJob("user_1", "ws_1", "repo_1", {}, db);

    await assert.rejects(
      () =>
        getRepositoryIndexJob("user_1", "ws_1", "repo_1", enqueued.job.id, db, {
          skipCache: true,
          getAccessToken: async () => "gho_token",
          githubClient: {
            listAccessibleRepositories: async () => {
              throw new Error("unused");
            },
            getRepositoryByFullName: async () => {
              throw new Error("unused");
            },
            getRepositoryById: async () => {
              throw new ServiceError("NOT_FOUND", 404, "Not found");
            },
          },
        }),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );
  });

  it("allows a workspace member to poll public job progress without a GitHub account", async () => {
    const { db, state } = createInMemoryJobDb();
    const enqueued = await enqueueManualIndexJob("user_1", "ws_1", "repo_1", {}, db);
    const seenTokens: Array<string | null> = [];

    const job = await getRepositoryIndexJob(
      "user_1",
      "ws_1",
      "repo_1",
      enqueued.job.id,
      db,
      {
        skipCache: true,
        getAccessToken: async () => {
          throw new ServiceError("BAD_REQUEST", 400, "No GitHub account linked.");
        },
        githubClient: {
          listAccessibleRepositories: async () => { throw new Error("unused"); },
          getRepositoryByFullName: async () => { throw new Error("unused"); },
          getRepositoryById: async (token) => {
            seenTokens.push(token);
            return {
              externalId: "1296269",
              owner: "octocat",
              name: "hello-world",
              fullName: "octocat/hello-world",
              description: null,
              visibility: "PUBLIC",
              defaultBranch: "main",
              url: "https://github.com/octocat/hello-world",
            };
          },
        },
      },
    );

    assert.equal(job.id, enqueued.job.id);
    assert.deepEqual(seenTokens, [null]);
    assert.equal(state.repositorySelect?.visibility, true);
  });
});
