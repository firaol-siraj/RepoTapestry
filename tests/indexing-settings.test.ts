import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ServiceError } from "../src/lib/services/errors";
import { updateWorkspaceIndexingSettings, queueWorkspaceReindex } from "../src/lib/services/indexing-settings-service";
import { indexingFailureBanner } from "../src/lib/settings/indexing-copy";
import { enforceUserRateLimit } from "../src/lib/services/rate-limit";

const VERSION = "2026-12-18T08:00:00.000Z";
const input = { autoIndexOnNewCommit: true, skipBuiltIns: false, exclusionPatterns: "src/**", historyRetentionDays: 90, version: VERSION };

describe("Indexing settings operations", () => {
  it("saves settings with optimistic versioning and a count-free audit record", async () => {
    const audit: unknown[] = [];
    const now = new Date("2026-12-18T08:00:01.000Z");
    const tx = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "ADMIN" }) },
      workspace: {
        updateMany: async ({ where }: { where: { updatedAt: Date } }) => {
          assert.equal(where.updatedAt.toISOString(), VERSION);
          return { count: 1 };
        },
        findUnique: async () => ({ ...input, updatedAt: now }),
      },
      workspaceAuditLog: { create: async ({ data }: { data: unknown }) => { audit.push(data); } },
    };
    const db = {
      workspaceMember: { findUnique: async () => ({ role: "ADMIN" }) },
      workspace: { findUnique: async () => ({ historyRetentionDays: 180 }) },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(tx),
    } as never;
    const result = await updateWorkspaceIndexingSettings("admin-a", "ws-a", input, db);
    assert.equal(result.settings.skipBuiltIns, false);
    assert.equal(result.updatedAt, now.toISOString());
    assert.equal(result.retentionDaysReduced, true);
    assert.deepEqual(audit, [{ workspaceId: "ws-a", actorUserId: "admin-a", action: "INDEXING_SETTINGS_UPDATED" }]);
  });

  it("returns 409 for a stale workspace version and 403 for a member", async () => {
    const staleDb = {
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      workspace: { findUnique: async () => ({ historyRetentionDays: 90 }) },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({ $queryRaw: async () => [], workspaceMember: { findUnique: async () => ({ role: "OWNER" }) }, workspace: { updateMany: async () => ({ count: 0 }) } }),
    } as never;
    await assert.rejects(updateWorkspaceIndexingSettings("owner-a", "ws-a", input, staleDb), (error: unknown) => error instanceof ServiceError && error.statusCode === 409);

    const memberDb = { workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) } } as never;
    await assert.rejects(updateWorkspaceIndexingSettings("member-a", "ws-a", input, memberDb), (error: unknown) => error instanceof ServiceError && error.statusCode === 403);
  });

  it("rejects unsafe patterns before attempting a database update", async () => {
    await assert.rejects(updateWorkspaceIndexingSettings("owner-a", "ws-a", { ...input, exclusionPatterns: "../secrets/**" }, {} as never), (error: unknown) => error instanceof ServiceError && error.statusCode === 400 && error.message.startsWith("Line 1:"));
  });

  it("queues only workspace-default repositories and writes an affected-count audit", async () => {
    const audit: unknown[] = [];
    let activeCountCalls = 0;
    const tx = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      repository: { findMany: async (args?: { where?: { id?: { in?: string[] } } }) => {
        const repositories = [
          { id: "repo-a", owner: "acme", name: "repo-a", fullName: "acme/repo-a", externalId: null, syncUserId: "owner-a" },
          { id: "repo-b", owner: "acme", name: "repo-b", fullName: "acme/repo-b", externalId: null, syncUserId: "owner-a" },
        ];
        return args?.where?.id?.in ? repositories.filter(({ id }) => args.where!.id!.in!.includes(id)) : repositories;
      } },
      repositoryIndexJob: {
        count: async () => ++activeCountCalls === 1 ? 0 : 1,
        createMany: async ({ data }: { data: readonly { repositoryId: string }[] }) => ({ count: data.length }),
      },
      workspaceAuditLog: { create: async ({ data }: { data: unknown }) => { audit.push(data); } },
    };
    const db = {
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      repository: { findMany: async () => tx.repository.findMany({ where: {} }) },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(tx),
    } as never;
    const result = await queueWorkspaceReindex("owner-a", "ws-a", db, {
      getAccessToken: async () => "oauth-token",
      skipCache: true,
      githubClient: {
        getRepositoryByFullName: async (_token: string, _owner: string, name: string) => {
          if (name === "repo-b") throw new ServiceError("NOT_FOUND", 404, "Not found.");
          return { id: "external-a" } as never;
        },
      } as never,
    });
    assert.equal(result.queuedCount, 1);
    assert.equal(result.activeCount, 1);
    assert.ok(result.batchId);
    assert.equal((audit[0] as { affectedCount: number }).affectedCount, 1);
    assert.equal(JSON.stringify(audit).includes("repo-a"), false);
    assert.equal(JSON.stringify(audit).includes("repo-b"), false);
  });

  it("formats computed failure banners with a bounded set of repository names", () => {
    assert.equal(indexingFailureBanner([]), null);
    assert.equal(indexingFailureBanner(["acme/billing-core"]), "1 repository failed its last indexing run (acme/billing-core).");
    assert.equal(indexingFailureBanner(["a", "b", "c", "d"]), "4 repositories failed their last indexing run (a, b, c, +1 more).");
  });

  it("rate-limits repeated re-index requests", () => {
    const key = `indexing-settings-test-${Date.now()}`;
    enforceUserRateLimit("owner-a", key, 1);
    assert.throws(() => enforceUserRateLimit("owner-a", key, 1), (error: unknown) => error instanceof ServiceError && error.statusCode === 429);
  });
});
