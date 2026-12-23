import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import {
  cancelWorkspaceGitHubDisconnect,
  processDueWorkspaceGitHubDisconnects,
  scheduleWorkspaceGitHubDisconnect,
} from "../src/lib/services/github-disconnect-service";

function scheduleDb(role: "OWNER" | "ADMIN" | "MEMBER" = "OWNER", activeDisconnect: { deleteAfter: Date } | null = null) {
  const disconnects: Array<Record<string, unknown>> = [];
  const audit: Array<Record<string, unknown>> = [];
  const db = {
    $queryRaw: async () => [],
    workspaceMember: { findUnique: async () => ({ role }) },
    workspace: { findUnique: async () => ({ slug: "acme-eng" }) },
    repository: { count: async () => 4 },
    workspaceGitHubDisconnect: {
      findFirst: async () => activeDisconnect,
      create: async ({ data }: { data: Record<string, unknown> }) => { disconnects.push(data); return data; },
    },
    workspaceAuditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { audit.push(data); return data; } },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
  };
  return { db, disconnects, audit };
}

describe("workspace GitHub disconnect schedule", () => {
  it("schedules a seven-day grace period and audits only the affected count", async () => {
    const { db, disconnects, audit } = scheduleDb();
    const now = new Date("2026-12-19T10:00:00.000Z");
    const result = await scheduleWorkspaceGitHubDisconnect("owner-1", "ws-1", "acme-eng", { db: db as never, now });
    assert.equal(result.deleteAfter, "2026-12-26T10:00:00.000Z");
    assert.equal(result.repositoryCount, 4);
    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0]?.workspaceId, "ws-1");
    assert.equal(disconnects[0]?.requestedByUserId, "owner-1");
    assert.equal(audit[0]?.action, "GITHUB_DISCONNECT_SCHEDULED");
    assert.equal(audit[0]?.affectedCount, 4);
    assert.deepEqual(Object.keys(audit[0]!).sort(), ["action", "actorUserId", "affectedCount", "createdAt", "id", "workspaceId"].sort());
  });

  it("denies non-owners and requires an exact typed slug", async () => {
    const admin = scheduleDb("ADMIN");
    await assert.rejects(
      scheduleWorkspaceGitHubDisconnect("admin-1", "ws-1", "acme-eng", { db: admin.db as never }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );
    const owner = scheduleDb();
    await assert.rejects(
      scheduleWorkspaceGitHubDisconnect("owner-1", "ws-1", " Acme-Eng ", { db: owner.db as never }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 400,
    );
    assert.equal(owner.disconnects.length, 0);
  });

  it("rejects a second active disconnect", async () => {
    const db = scheduleDb("OWNER", { deleteAfter: new Date("2026-12-26T10:00:00.000Z") });
    await assert.rejects(
      scheduleWorkspaceGitHubDisconnect("owner-1", "ws-1", "acme-eng", { db: db.db as never }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 409,
    );
    assert.equal(db.disconnects.length, 0);
  });
});

describe("reconnection cancels pending workspace removal", () => {
  it("requires a valid current user's GitHub token and cancels only the pending workspace record", async () => {
    const audit: Array<Record<string, unknown>> = [];
    let canceledAtIso: string | null = null;
    const db = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
      account: { findFirst: async () => ({ id: "github-account-user-a" }) },
      workspaceGitHubDisconnect: {
        findFirst: async () => ({ id: "pending-1" }),
        updateMany: async ({ data }: { data: { canceledAt: Date } }) => { canceledAtIso = data.canceledAt.toISOString(); return { count: 1 }; },
      },
      workspaceAuditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { audit.push(data); return data; } },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
    };
    let verifiedToken = "";
    const result = await cancelWorkspaceGitHubDisconnect("member-a", "ws-a", {
      db: db as never,
      now: new Date("2026-12-22T10:00:00.000Z"),
      getAccessToken: async (userId) => `token-for-${userId}`,
      verifyAccessToken: async (token) => { verifiedToken = token; return { id: "123", login: "member-a" }; },
    });
    assert.deepEqual(result, { canceled: true });
    assert.equal(verifiedToken, "token-for-member-a");
    assert.equal(canceledAtIso, "2026-12-22T10:00:00.000Z");
    assert.equal(audit[0]?.workspaceId, "ws-a");
    assert.equal(audit[0]?.actorUserId, "member-a");
    assert.equal(audit[0]?.action, "GITHUB_DISCONNECT_CANCELLED");
  });

  it("does not cancel removal when the GitHub token is rejected", async () => {
    let updated = false;
    const db = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
      account: { findFirst: async () => ({ id: "github-account-user-a" }) },
      workspaceGitHubDisconnect: { findFirst: async () => ({ id: "pending-1" }), updateMany: async () => { updated = true; return { count: 1 }; } },
      workspaceAuditLog: { create: async () => undefined },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
    };
    await assert.rejects(cancelWorkspaceGitHubDisconnect("member-a", "ws-a", {
      db: db as never,
      getAccessToken: async () => "stale-token",
      verifyAccessToken: async () => { throw new ServiceError("UNAUTHORIZED", 401, "GitHub authorization expired."); },
    }), ServiceError);
    assert.equal(updated, false);
  });
});

describe("due workspace GitHub disconnects", () => {
  it("deletes only GitHub repositories and queues snapshots for durable cleanup", async () => {
    const deletedRepositoryIds: string[][] = [];
    const cleanupTasks: string[][] = [];
    const audit: Array<Record<string, unknown>> = [];
    let dueWhere: unknown;
    const db = {
      $queryRaw: async () => [],
      workspaceGitHubDisconnect: {
        findMany: async ({ where }: { where: unknown }) => { dueWhere = where; return [{ id: "disconnect-1", workspaceId: "ws-1", requestedByUserId: "owner-1" }]; },
        updateMany: async () => ({ count: 1 }),
      },
      repository: {
        findMany: async ({ where }: { where: { workspaceId: string; provider: string } }) => {
          assert.deepEqual(where, { workspaceId: "ws-1", provider: "GITHUB" });
          return [{ id: "github-repo-1" }];
        },
        updateMany: async () => ({ count: 1 }),
        deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => { deletedRepositoryIds.push(where.id.in); return { count: where.id.in.length }; },
      },
      graphSnapshot: {
        findMany: async () => [{ storageKey: "snap_a.json" }],
        deleteMany: async () => ({ count: 1 }),
      },
      workspaceSnapshotCleanupTask: { create: async ({ data }: { data: { storageKeys: string[] } }) => { cleanupTasks.push(data.storageKeys); return { id: "cleanup-1" }; } },
      workspace: { updateMany: async () => ({ count: 0 }) },
      investigation: { deleteMany: async () => ({ count: 2 }) },
      graphChange: { deleteMany: async () => ({ count: 0 }) },
      graphEdge: { deleteMany: async () => ({ count: 0 }) },
      graphNode: { deleteMany: async () => ({ count: 0 }) },
      repositoryRevision: { deleteMany: async () => ({ count: 1 }) },
      workspaceAuditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { audit.push(data); return data; } },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
    };
    const now = new Date("2026-12-26T10:00:00.000Z");
    const result = await processDueWorkspaceGitHubDisconnects({ db: db as never, now, limit: 10 });
    assert.deepEqual(result, { processed: 1, repositoriesDeleted: 1, snapshotKeysQueued: 1 });
    assert.deepEqual(dueWhere, { deleteAfter: { lte: now }, canceledAt: null, completedAt: null });
    assert.deepEqual(deletedRepositoryIds, [["github-repo-1"]]);
    assert.deepEqual(cleanupTasks, [["snap_a.json"]]);
    assert.equal(audit[0]?.workspaceId, "ws-1");
    assert.equal(audit[0]?.affectedCount, 1);
    assert.equal(audit[0]?.action, "GITHUB_DISCONNECT_COMPLETED");
    assert.equal(JSON.stringify(audit).includes("snap_a.json"), false);
  });
});
