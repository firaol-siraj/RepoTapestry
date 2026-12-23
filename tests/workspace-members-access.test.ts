import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrismaExecutor } from "../src/lib/services/workspace-service";
import {
  getMembersSettingsData,
  listWorkspaceInvitations,
  createWorkspaceInvitation,
  transferOwnershipForSettings,
} from "../src/lib/services/workspace-members-service";
import { ServiceError } from "../src/lib/services/errors";

function accessDb(role: "OWNER" | "ADMIN" | "MEMBER" | null) {
  const findUnique = async () => role ? { id: "membership-1", workspaceId: "workspace-1", userId: "user-1", role } : null;
  const tx = { $queryRaw: async () => [], workspaceMember: { findUnique } };
  const db = {
    workspaceMember: { findUnique },
    $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx),
  };
  return db as unknown as PrismaExecutor;
}

describe("Members settings access", () => {
  it("returns not found for non-members without reading workspace details", async () => {
    let workspaceReads = 0;
    const db = {
      workspaceMember: { findUnique: async () => null },
      workspace: { findUnique: async () => { workspaceReads += 1; return null; } },
    } as unknown as PrismaExecutor;

    await assert.rejects(
      () => getMembersSettingsData("user-outsider", "workspace-secret", db),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 404,
    );
    assert.equal(workspaceReads, 0);
  });

  it("returns forbidden when a member tries to create an invitation", async () => {
    await assert.rejects(
      () => createWorkspaceInvitation(
        "user-1",
        "workspace-1",
        { email: "person@example.com", role: "MEMBER" },
        accessDb("MEMBER") as unknown as typeof import("../src/lib/prisma").prisma,
      ),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );
  });

  it("returns not found for non-members on invitation endpoints", async () => {
    await assert.rejects(
      () => listWorkspaceInvitations("user-outsider", "workspace-secret", "ALL", {}, accessDb(null)),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 404,
    );
  });

  it("transfers ownership atomically, demotes the current owner, and audits a count only", async () => {
    const calls: Array<{ method: string; args?: unknown }> = [];
    const tx = {
      $queryRaw: async () => [],
      workspaceMember: {
        findUnique: async () => ({ id: "owner-membership", workspaceId: "workspace-1", userId: "owner-user", role: "OWNER" }),
        findFirst: async () => ({ id: "target-membership", role: "ADMIN" }),
        updateMany: async (args: unknown) => { calls.push({ method: "updateMany", args }); return { count: 1 }; },
        update: async (args: unknown) => { calls.push({ method: "update", args }); return {}; },
      },
      workspace: { findUnique: async () => ({ slug: "acme-eng" }) },
      workspaceInvitation: { updateMany: async (args: unknown) => { calls.push({ method: "invitationUpdateMany", args }); return { count: 1 }; } },
      workspaceAuditLog: { create: async (args: unknown) => { calls.push({ method: "audit", args }); return {}; } },
    };
    const db = {
      $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx),
    } as unknown as typeof import("../src/lib/prisma").prisma;

    const result = await transferOwnershipForSettings("owner-user", "workspace-1", {
      targetMemberId: "target-membership",
      confirmationSlug: "acme-eng",
    }, db);

    assert.deepEqual(result, { previousOwnerId: "owner-membership", newOwnerId: "target-membership" });
    assert.equal(calls[0]?.method, "updateMany");
    assert.equal(calls[1]?.method, "update");
    assert.equal(calls[2]?.method, "invitationUpdateMany");
    assert.equal(calls[3]?.method, "audit");
    const audit = calls[3]?.args as { data: Record<string, unknown> };
    assert.deepEqual(audit.data, {
      id: audit.data.id,
      workspaceId: "workspace-1",
      actorUserId: "owner-user",
      action: "OWNERSHIP_TRANSFERRED",
      affectedCount: 1,
    });
    assert.equal("name" in audit.data, false);
    assert.equal("email" in audit.data, false);
  });
});
