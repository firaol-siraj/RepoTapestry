import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ServiceError } from "../src/lib/services/errors";
import {
  deleteWorkspaceConfirmationSchema,
  settingsWorkspaceSlugSchema,
  updateWorkspaceGeneralSchema,
  updateWorkspacePreferencesSchema,
} from "../src/lib/validation/workspace-settings";
import {
  getWorkspaceGeneralSettings,
  deleteWorkspaceWithConfirmation,
  processWorkspaceSnapshotCleanupTasks,
  requireSettingsWorkspaceMembership,
  updateWorkspaceGeneralSettings,
  updateWorkspacePreferences,
} from "../src/lib/services/workspace-settings-service";
import { updateWorkspace } from "../src/lib/services/workspace-service";
import type { GitHubClient } from "../src/lib/integrations/github-client";
import type { WorkspaceRole } from "../src/generated/prisma/client";
import type { SnapshotStore } from "../src/lib/indexing/snapshot-store";

const VERSION = "2026-12-17T00:00:00.000Z";

describe("workspace general settings validation", () => {
  it("normalizes valid slugs and rejects reserved, malformed, short, and long slugs", () => {
    assert.equal(settingsWorkspaceSlugSchema.parse(" Acme-Team "), "acme-team");
    for (const slug of ["settings", "api", "a", "-acme", "acme-", "acme--team", "has space", "a".repeat(41)]) {
      assert.equal(settingsWorkspaceSlugSchema.safeParse(slug).success, false, slug);
    }
  });

  it("validates name bounds, description length, controls, and changed-field requirement", () => {
    assert.equal(updateWorkspaceGeneralSchema.parse({ name: "  Acme  ", version: VERSION }).name, "Acme");
    assert.equal(updateWorkspaceGeneralSchema.safeParse({ name: "A", version: VERSION }).success, false);
    assert.equal(updateWorkspaceGeneralSchema.safeParse({ name: "A\nB", version: VERSION }).success, false);
    assert.equal(updateWorkspaceGeneralSchema.safeParse({ description: "x".repeat(281), version: VERSION }).success, false);
    assert.equal(updateWorkspaceGeneralSchema.safeParse({ version: VERSION }).success, false);
  });

  it("accepts only supported preferences and exact-name delete payloads", () => {
    assert.equal(updateWorkspacePreferencesSchema.safeParse({ defaultLandingPage: "EVOLUTION", version: VERSION }).success, true);
    assert.equal(updateWorkspacePreferencesSchema.safeParse({ defaultLandingPage: "UNKNOWN", version: VERSION }).success, false);
    assert.equal(deleteWorkspaceConfirmationSchema.safeParse({ name: "Acme Engineering" }).success, true);
    assert.equal(deleteWorkspaceConfirmationSchema.safeParse({ name: "Acme" }).success, true);
    assert.equal(deleteWorkspaceConfirmationSchema.safeParse({ name: "" }).success, false);
  });
});

function membershipDb(role: WorkspaceRole | null) {
  return {
    workspaceMember: {
      findUnique: async () => role ? { role } : null,
    },
  } as never;
}

describe("workspace settings authorization and concurrency", () => {
  it("allows owners and admins to edit, members to read only, and hides non-member workspaces", async () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      const member = await requireSettingsWorkspaceMembership("user-a", "ws-a", membershipDb(role));
      assert.equal(member.role, role);
    }
    assert.equal((await requireSettingsWorkspaceMembership("user-b", "ws-a", membershipDb("MEMBER"))).role, "MEMBER");
    await assert.rejects(
      requireSettingsWorkspaceMembership("user-c", "ws-a", membershipDb(null)),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 404,
    );
    await assert.rejects(
      requireSettingsWorkspaceMembership("user-b", "ws-a", membershipDb("MEMBER"), "EDIT_SETTINGS"),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );
  });

  it("returns 409 when the workspace version changed", async () => {
    const tx = {
      $queryRaw: async () => [],
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      workspace: { updateMany: async () => ({ count: 0 }) },
    };
    const db = {
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation(tx),
    } as never;
    await assert.rejects(
      updateWorkspaceGeneralSettings("user-a", "ws-a", { name: "Updated name", version: VERSION }, db),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 409,
    );
  });

  it("requires the exact workspace name before starting deletion", async () => {
    const db = {
      workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ role: "OWNER" }) },
        workspace: { findUnique: async () => ({ name: "Acme Engineering" }) },
      }),
    } as never;
    await assert.rejects(
      deleteWorkspaceWithConfirmation("user-a", "ws-a", { name: "Acme" }, db),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 400,
    );
  });

  it("keeps failed snapshot removals in a retryable task without retaining provider errors", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const now = new Date(VERSION);
    const db = {
      workspaceSnapshotCleanupTask: {
        findMany: async () => [{
          id: "cleanup-a",
          storageKeys: ["snapshot-key-a"],
          attemptCount: 0,
          nextAttemptAt: now,
          lastError: null,
          createdAt: now,
          completedAt: null,
        }],
        update: async ({ data }: { data: Record<string, unknown> }) => { updates.push(data); },
      },
    } as never;
    const snapshotStore = {
      deleteSnapshot: async () => { throw new Error("private storage detail"); },
    } as unknown as SnapshotStore;
    const result = await processWorkspaceSnapshotCleanupTasks({ db, snapshotStore, now });
    assert.deepEqual(result, { processed: 1, completed: 0, pending: 1 });
    assert.deepEqual(updates[0]?.storageKeys, ["snapshot-key-a"]);
    assert.equal(updates[0]?.lastError, "Snapshot cleanup will retry.");
    assert.equal(JSON.stringify(updates).includes("private storage detail"), false);
  });

  it("falls back to a readable repository without returning the configured inaccessible repository", async () => {
    const now = new Date(VERSION);
    const readable = {
      id: "repo-readable",
      workspaceId: "ws-a",
      provider: "GITHUB",
      externalId: null,
      owner: "acme",
      name: "platform",
      fullName: "acme/platform",
      defaultBranch: "main",
      visibility: "PRIVATE",
      indexingStatus: "READY",
      currentRevisionId: null,
      lastIndexedAt: null,
      createdAt: now,
      updatedAt: now,
      _count: { revisions: 0, graphNodes: 0, investigations: 0 },
    };
    const inaccessible = { ...readable, id: "repo-hidden", name: "hidden", fullName: "acme/hidden" };
    const db = {
      workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
      workspace: {
        findUnique: async (args: { select?: unknown }) => args.select
          ? { defaultRepositoryId: "repo-hidden" }
          : {
              id: "ws-a",
              name: "Acme Engineering",
              slug: "acme-eng",
              description: "",
              defaultLandingPage: "OVERVIEW",
              defaultRepositoryId: "repo-hidden",
              createdAt: now,
              updatedAt: now,
              members: [{ user: { name: "Maya Lin", email: "maya@example.com" } }],
            },
      },
      repository: { findMany: async () => [inaccessible, readable] },
    } as never;
    const githubClient = {
      getRepositoryByFullName: async (_token: string, _owner: string, name: string) => {
        if (name === "hidden") throw new ServiceError("FORBIDDEN", 403, "No access.");
        return {};
      },
    } as unknown as GitHubClient;
    const settings = await getWorkspaceGeneralSettings("user-b", "ws-a", db, {
      getAccessToken: async () => "test-token",
      githubClient,
      skipCache: true,
    });
    assert.equal(settings.preferences.defaultRepositoryId, "repo-readable");
    assert.deepEqual(settings.repositories.map((repo) => repo.id), ["repo-readable"]);
    assert.equal(JSON.stringify(settings).includes("repo-hidden"), false);
  });

  it("locks the workspace, rechecks role, and enforces optimistic version in updateWorkspacePreferences", async () => {
    const events: string[] = [];
    const now = new Date(VERSION);
    const okDb = {
      workspaceMember: { findUnique: async () => ({ role: "ADMIN" }) },
      workspace: {
        findUnique: async () => ({
          id: "ws-a",
          name: "Acme",
          slug: "acme",
          description: "",
          defaultLandingPage: "EVOLUTION",
          defaultRepositoryId: null,
          createdAt: now,
          updatedAt: now,
          members: [{ user: { name: "Admin", email: "admin@example.com" } }],
        }),
      },
      repository: { findMany: async () => [] },
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
        $queryRaw: async () => { events.push("lock"); return []; },
        workspaceMember: { findUnique: async () => { events.push("recheck"); return { role: "ADMIN" }; } },
        workspace: {
          updateMany: async () => { events.push("update"); return { count: 1 }; },
        },
      }),
    } as never;
    const updated = await updateWorkspacePreferences("admin-a", "ws-a", { defaultLandingPage: "EVOLUTION", version: VERSION }, okDb, { skipCache: true });
    assert.equal(updated.preferences.defaultLandingPage, "EVOLUTION");
    assert.deepEqual(events, ["lock", "recheck", "update"]);

    const memberDb = {
      workspaceMember: { findUnique: async () => ({ role: "ADMIN" }) },
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
        $queryRaw: async () => [],
        workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
      }),
    } as never;
    await assert.rejects(
      updateWorkspacePreferences("member-a", "ws-a", { defaultLandingPage: "EVOLUTION", version: VERSION }, memberDb),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
    );
  });

  it("locks the workspace and rechecks EDIT_SETTINGS role in updateWorkspace", async () => {
    const events: string[] = [];
    const now = new Date(VERSION);
    const db = {
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
        $queryRaw: async () => { events.push("lock"); return []; },
        workspaceMember: { findUnique: async () => { events.push("recheck"); return { id: "m-1", workspaceId: "ws-a", userId: "admin-a", role: "ADMIN" }; } },
        workspace: {
          update: async () => {
            events.push("update");
            return {
              id: "ws-a",
              name: "Renamed",
              slug: "renamed",
              defaultLandingPage: "OVERVIEW",
              aiInvestigationsEnabled: true,
              createdAt: now,
              updatedAt: now,
              _count: { members: 2, repositories: 0 },
            };
          },
        },
      }),
    } as never;
    const res = await updateWorkspace("admin-a", "ws-a", { name: "Renamed" }, db);
    assert.equal(res.name, "Renamed");
    assert.deepEqual(events, ["lock", "recheck", "update"]);
  });
});
