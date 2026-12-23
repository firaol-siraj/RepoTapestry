import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ServiceError } from "../src/lib/services/errors";
import {
  deleteWorkspaceSavedInvestigations,
  getWorkspaceAIDataSettings,
  updateWorkspaceAIInvestigations,
} from "../src/lib/services/ai-data-settings-service";
import { clearRepositoryAccessCache } from "../src/lib/services/repository-access-service";

const VERSION = "2026-12-18T08:00:00.000Z";
const readableRepository = {
  id: "repo-readable",
  owner: "acme",
  name: "payroll-service",
  fullName: "acme/payroll-service",
  externalId: "repo-101",
};

describe("AI & Data settings services", () => {
  it("returns excluded counts but only names for repositories the member can read", async () => {
    clearRepositoryAccessCache();
    const now = new Date(VERSION);
    const db = {
      workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
      workspace: { findUnique: async () => ({ id: "ws-a", name: "Acme Engineering", slug: "acme-eng", updatedAt: now, aiInvestigationsEnabled: true, skipBuiltIns: true, exclusionPatterns: "*.generated.ts" }) },
      repository: {
        count: async () => 2,
        findMany: async () => [readableRepository, { ...readableRepository, id: "repo-hidden", externalId: "repo-202", name: "payroll-private", fullName: "acme/payroll-private" }],
      },
      investigation: { count: async () => 1 },
    } as never;
    const result = await getWorkspaceAIDataSettings("user-a", "ws-a", db, {
      getAccessToken: async () => "user-token",
      skipCache: true,
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryByFullName: async () => { throw new Error("unused"); },
        getRepositoryById: async (_token: string, id: string) => {
          if (id === "repo-202") throw new ServiceError("FORBIDDEN", 403, "No read access.");
          return {} as never;
        },
      } as never,
    });
    assert.equal(result.excludedRepositories.totalCount, 2);
    assert.equal(result.excludedRepositories.hiddenCount, 1);
    assert.deepEqual(result.excludedRepositories.visibleNames, ["acme/payroll-service"]);
    assert.equal(result.savedInvestigationCount, 1);
    assert.equal(result.workspacePatternsConfigured, true);
    assert.deepEqual(result.indexingExclusions, { skipBuiltIns: true });
    assert.equal(JSON.stringify(result).includes("payroll-private"), false);
  });

  it("allows owners and admins to change the toggle, records an audit event, and rejects stale versions", async () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      const audit: unknown[] = [];
      const now = new Date(VERSION);
      const tx = {
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ role }) },
        workspace: { updateMany: async () => ({ count: 1 }) },
        workspaceAuditLog: { create: async (args: unknown) => { audit.push(args); } },
      };
      const db = {
        $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(tx),
        workspaceMember: tx.workspaceMember,
        workspace: { findUnique: async () => ({ aiInvestigationsEnabled: false, updatedAt: now }) },
      } as never;
      const result = await updateWorkspaceAIInvestigations("user-a", "ws-a", { enabled: false, version: VERSION }, db);
      assert.equal(result.enabled, false);
      assert.equal(audit.length, 1);
      assert.deepEqual((audit[0] as { data: unknown }).data, { workspaceId: "ws-a", actorUserId: "user-a", action: "AI_INVESTIGATIONS_PAUSED" });
    }

    const staleDb = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ role: "ADMIN" }) },
        workspace: { updateMany: async () => ({ count: 0 }) },
      }),
    } as never;
    await assert.rejects(updateWorkspaceAIInvestigations("user-a", "ws-a", { enabled: true, version: VERSION }, staleDb), (error: unknown) => error instanceof ServiceError && error.statusCode === 409);
  });

  it("returns 403 for member toggle attempts", async () => {
    const db = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
      }),
    } as never;
    await assert.rejects(updateWorkspaceAIInvestigations("user-b", "ws-a", { enabled: false, version: VERSION }, db), (error: unknown) => error instanceof ServiceError && error.statusCode === 403);
  });

  it("deletes only this workspace's investigations and writes a count-only audit entry", async () => {
    let deleteWhere: unknown;
    let auditData: unknown;
    const tx = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      workspace: { findUnique: async () => ({ slug: "acme-eng" }) },
      investigation: { deleteMany: async ({ where }: { where: unknown }) => { deleteWhere = where; return { count: 3 }; } },
      workspaceAuditLog: { create: async ({ data }: { data: unknown }) => { auditData = data; } },
    };
    const db = { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(tx) } as never;
    const result = await deleteWorkspaceSavedInvestigations("owner-a", "ws-a", { slug: "acme-eng" }, db);
    assert.deepEqual(result, { deletedCount: 3 });
    assert.deepEqual(deleteWhere, { workspaceId: "ws-a" });
    assert.deepEqual(auditData, { workspaceId: "ws-a", actorUserId: "owner-a", action: "AI_INVESTIGATIONS_DELETED", affectedCount: 3 });
    assert.equal(JSON.stringify(auditData).includes("file"), false);
    assert.equal(JSON.stringify(auditData).includes("question"), false);
  });

  it("rejects non-owner delete attempts and mismatched typed slugs before deleting", async () => {
    const memberDb = { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({ $queryRaw: async () => [], workspaceMember: { findUnique: async () => ({ role: "ADMIN" }) } }) } as never;
    await assert.rejects(deleteWorkspaceSavedInvestigations("admin-a", "ws-a", { slug: "acme-eng" }, memberDb), (error: unknown) => error instanceof ServiceError && error.statusCode === 403);

    let deleteCount = 0;
    const tx = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      workspace: { findUnique: async () => ({ slug: "acme-eng" }) },
      investigation: { deleteMany: async () => { deleteCount += 1; return { count: 0 }; } },
      workspaceAuditLog: { create: async () => undefined },
    };
    const ownerDb = { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(tx) } as never;
    await assert.rejects(deleteWorkspaceSavedInvestigations("owner-a", "ws-a", { slug: "wrong" }, ownerDb), (error: unknown) => error instanceof ServiceError && error.statusCode === 400);
    assert.equal(deleteCount, 0);
  });

  it("returns not found for a user outside the workspace before attempting deletion", async () => {
    let deleteCount = 0;
    const db = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => null },
        investigation: { deleteMany: async () => { deleteCount += 1; return { count: 0 }; } },
      }),
    } as never;
    await assert.rejects(
      deleteWorkspaceSavedInvestigations("user-b", "ws-a", { slug: "acme-eng" }, db),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 404,
    );
    assert.equal(deleteCount, 0);
  });
});
