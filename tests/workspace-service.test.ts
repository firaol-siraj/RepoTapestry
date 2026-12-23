import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { ServiceError } from "../src/lib/services/errors";
import {
  deleteWorkspace,
  getWorkspaceForUser,
  isUniqueConstraintError,
  listWorkspaceMembers,
  listWorkspacesForUser,
  requireWorkspaceMembership,
  updateWorkspace,
} from "../src/lib/services/workspace-service";

const NOW = new Date("2026-12-23T00:00:00.000Z");

describe("workspace-service", () => {
  it("enforces workspace membership and action permissions in requireWorkspaceMembership", async () => {
    const outsiderDb = {
      workspaceMember: { findUnique: async () => null },
    } as never;
    await assert.rejects(
      () => requireWorkspaceMembership(outsiderDb, "user-1", "ws-1"),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );

    const memberDb = {
      workspaceMember: { findUnique: async () => ({ id: "m-1", workspaceId: "ws-1", userId: "user-1", role: "MEMBER" }) },
    } as never;
    await assert.rejects(
      () => requireWorkspaceMembership(memberDb, "user-1", "ws-1", "EDIT_SETTINGS"),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );

    const ok = await requireWorkspaceMembership(memberDb, "user-1", "ws-1", "VIEW_SETTINGS");
    assert.equal(ok.role, "MEMBER");
  });

  it("lists workspaces for a user and returns 404 when getWorkspaceForUser cannot find the workspace", async () => {
    const listDb = {
      workspace: {
        findMany: async () => [{
          id: "ws-1",
          name: "Acme",
          slug: "acme",
          defaultLandingPage: null,
          aiInvestigationsEnabled: true,
          createdAt: NOW,
          updatedAt: NOW,
          members: [{ role: "OWNER" }],
          _count: { members: 3, repositories: 2 },
        }],
      },
    } as never;
    const listed = await listWorkspacesForUser("user-1", listDb);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.defaultLandingPage, "OVERVIEW");
    assert.equal(listed[0]?.role, "OWNER");
    assert.equal(listed[0]?.memberCount, 3);

    const missingDb = {
      workspaceMember: { findUnique: async () => ({ id: "m-1", workspaceId: "ws-1", userId: "user-1", role: "OWNER" }) },
      workspace: { findUnique: async () => null },
    } as never;
    await assert.rejects(
      () => getWorkspaceForUser("user-1", "ws-1", missingDb),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 404,
    );
  });

  it("locks workspace, rechecks EDIT_SETTINGS, and maps duplicate slugs to 409 in updateWorkspace", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
      code: "P2002",
      clientVersion: "7.10.1",
    });
    assert.equal(isUniqueConstraintError(p2002), true);

    const conflictDb = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ id: "m-1", workspaceId: "ws-1", userId: "admin-1", role: "ADMIN" }) },
        workspace: { update: async () => { throw p2002; } },
      }),
    } as never;

    await assert.rejects(
      () => updateWorkspace("admin-1", "ws-1", { slug: "taken-slug" }, conflictDb),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 409,
    );
  });

  it("requires DELETE_WORKSPACE in deleteWorkspace and deletes investigations, repositories, and workspace", async () => {
    const adminDb = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ id: "m-1", workspaceId: "ws-1", userId: "admin-1", role: "ADMIN" }) },
      }),
    } as never;
    await assert.rejects(
      () => deleteWorkspace("admin-1", "ws-1", adminDb),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );

    const ops: string[] = [];
    const ownerDb = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        $queryRaw: async () => { ops.push("lock"); return []; },
        workspaceMember: { findUnique: async () => { ops.push("recheck"); return { id: "m-1", workspaceId: "ws-1", userId: "owner-1", role: "OWNER" }; } },
        repository: { findMany: async () => [] },
        investigation: { deleteMany: async () => { ops.push("delete-investigations"); return { count: 0 }; } },
        workspace: { delete: async () => { ops.push("delete-workspace"); return { id: "ws-1" }; } },
      }),
    } as never;

    const result = await deleteWorkspace("owner-1", "ws-1", ownerDb);
    assert.deepEqual(result, { deletedId: "ws-1" });
    assert.deepEqual(ops, ["lock", "recheck", "delete-investigations", "delete-workspace"]);
  });

  it("masks member emails for MEMBER callers and preserves them for ADMIN/OWNER in listWorkspaceMembers", async () => {
    const rows = [
      {
        id: "m-owner",
        workspaceId: "ws-1",
        userId: "owner-1",
        role: "OWNER",
        createdAt: NOW,
        user: { id: "owner-1", name: "Owner", email: "owner@example.test", avatarUrl: null },
      },
      {
        id: "m-member",
        workspaceId: "ws-1",
        userId: "member-1",
        role: "MEMBER",
        createdAt: NOW,
        user: { id: "member-1", name: "Member", email: "member@example.test", avatarUrl: null },
      },
    ];
    const makeDb = (role: "MEMBER" | "ADMIN") => ({
      workspaceMember: {
        findUnique: async () => ({ id: "caller", workspaceId: "ws-1", userId: "caller-1", role }),
        findMany: async () => rows.map((r) => ({ ...r, user: { ...r.user } })),
      },
    }) as never;

    const asMember = await listWorkspaceMembers("member-1", "ws-1", makeDb("MEMBER"));
    assert.equal(asMember.every((m) => m.user.email === null), true);

    const asAdmin = await listWorkspaceMembers("admin-1", "ws-1", makeDb("ADMIN"));
    assert.equal(asAdmin[0]?.user.email, "owner@example.test");
  });
});
