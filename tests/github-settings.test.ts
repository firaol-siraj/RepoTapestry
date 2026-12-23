import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import { getWorkspaceGitHubSettings } from "../src/lib/services/github-settings-service";
import type { NormalizedGitHubRepository } from "../src/lib/integrations/github-client";
import { describeGitHubScope, hasBroaderThanReadOnlyGitHubScopes } from "../src/lib/settings/github-scopes";
import { reportedIndexingPercent } from "../src/lib/settings/github-view-model";
import { isRepositoryOutOfDate } from "../src/lib/repositories/freshness";

const now = new Date("2026-12-19T10:00:00.000Z");

function row(id: string, fullName: string, externalId: string, commitSha = "head-a") {
  return {
    id,
    owner: fullName.split("/")[0]!,
    name: fullName.split("/")[1]!,
    fullName,
    externalId,
    visibility: "PRIVATE" as const,
    defaultBranch: "main",
    indexingStatus: "READY" as const,
    lastCheckedHeadSha: "head-a",
    currentRevision: { commitSha },
    evolutionCursors: [{ lastSyncedAt: now }],
  };
}

function createSettingsDb() {
  const repositories = [
    row("repo-a", "acme/payments", "101"),
    row("repo-b", "acme/payroll", "202"),
    row("repo-c", "acme/public-docs", "303"),
  ];
  const db = {
    workspaceMember: { findUnique: async ({ where }: { where: { workspaceId_userId: { userId: string } } }) => ({ role: "MEMBER", userId: where.workspaceId_userId.userId }) },
    workspace: { findUnique: async () => ({ id: "ws-1", name: "Acme Engineering", slug: "acme-eng", updatedAt: now, githubDisconnects: [] }) },
    repository: { findMany: async () => repositories },
    account: { findMany: async ({ where }: { where: { userId: string } }) => [{ id: `account-${where.userId}`, providerId: "github", scope: "read:user user:email", createdAt: now, updatedAt: now }] },
  };
  return { db, repositories };
}

function githubClientFor(accessibleExternalIds: readonly string[]) {
  const records: NormalizedGitHubRepository[] = accessibleExternalIds.map((externalId) => ({
    externalId,
    owner: "acme",
    name: `repo-${externalId}`,
    fullName: externalId === "101" ? "acme/payments" : externalId === "202" ? "acme/payroll" : "acme/public-docs",
    description: null,
    visibility: "PRIVATE",
    defaultBranch: "main",
    url: `https://github.com/acme/repo-${externalId}`,
  }));
  return {
    listAccessibleRepositories: async () => ({ repositories: records, page: 1, perPage: 100, hasNextPage: false, nextPage: null }),
    getRepositoryByFullName: async () => records[0]!,
    getRepositoryById: async () => records[0]!,
  };
}

describe("GitHub settings access is caller-specific", () => {
  it("filters repository rows and counts to each caller's GitHub-readable list", async () => {
    const { db } = createSettingsDb();
    const settingsFor = (userId: string, ids: string[]) => getWorkspaceGitHubSettings(userId, "ws-1", {}, {
      db: db as never,
      getAccessToken: async (id) => id,
      getAuthenticatedUser: async (token) => ({ id: token, login: token }),
      githubClient: githubClientFor(ids),
    });
    const [userA, userB] = await Promise.all([
      settingsFor("user-a", ["101"]),
      settingsFor("user-b", ["202", "303"]),
    ]);

    assert.deepEqual(userA.repositories.allItems?.map(({ fullName }) => fullName), ["acme/payments"]);
    assert.equal(userA.repositories.totalCount, 1);
    assert.equal(userA.repositories.indexedCount, 1);
    assert.deepEqual(userB.repositories.allItems?.map(({ fullName }) => fullName), ["acme/payroll", "acme/public-docs"]);
    assert.equal(userB.repositories.totalCount, 2);
    assert.equal(JSON.stringify(userA).includes("acme/payroll"), false);
    assert.equal(JSON.stringify(userB).includes("acme/payments"), false);
    assert.equal(JSON.stringify(userA).includes("user-a"), true);
    assert.equal(JSON.stringify(userA).includes("accessToken"), false);
  });

  it("returns no repository names or counts when GitHub rejects a stored token", async () => {
    const { db } = createSettingsDb();
    const settings = await getWorkspaceGitHubSettings("user-a", "ws-1", {}, {
      db: db as never,
      getAccessToken: async () => { throw new ServiceError("UNAUTHORIZED", 401, "GitHub authorization expired."); },
      getAuthenticatedUser: async () => ({ id: "unused", login: "unused" }),
      githubClient: githubClientFor(["101", "202", "303"]),
    });
    assert.equal(settings.connection.state, "NEEDS_RECONNECTION");
    assert.equal(settings.repositories.totalCount, 0);
    assert.deepEqual(settings.repositories.items, []);
  });
});

describe("GitHub OAuth permission display", () => {
  it("keeps the profile scopes non-broad and marks repo write scopes as broad", () => {
    assert.equal(hasBroaderThanReadOnlyGitHubScopes(["read:user", "user:email"]), false);
    assert.equal(hasBroaderThanReadOnlyGitHubScopes(["repo"]), true);
    assert.equal(hasBroaderThanReadOnlyGitHubScopes(["future:unknown-scope"]), true);
    assert.match(describeGitHubScope("repo"), /write operations/);
  });
});

describe("GitHub settings status helpers", () => {
  it("uses the same remote-head rule to decide when a repository is out of date", () => {
    assert.equal(isRepositoryOutOfDate("a4f9c21", "D83E109"), true);
    assert.equal(isRepositoryOutOfDate("a4f9c21", null), false);
    assert.equal(isRepositoryOutOfDate(null, "d83e109"), false);
    assert.equal(isRepositoryOutOfDate("same", "SAME"), false);
  });

  it("shows a numeric indexing percentage only when one was reported", () => {
    assert.equal(reportedIndexingPercent(68), 68);
    assert.equal(reportedIndexingPercent(null), null);
    assert.equal(reportedIndexingPercent(undefined), null);
    assert.equal(reportedIndexingPercent(130), null);
    assert.equal(reportedIndexingPercent(-1), null);
  });
});
