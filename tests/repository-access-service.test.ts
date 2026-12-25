import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import {
  clearRepositoryAccessCache,
  filterReadableRepositoriesForUser,
} from "../src/lib/services/repository-access-service";
import { listRepositoriesForWorkspace } from "../src/lib/services/repository-service";
import type { GitHubClient } from "../src/lib/integrations/github-client";

const USER_A = "user_a";
const USER_B = "user_b";
const WS_ID = "ws_shared";

function createStubGitHubClient(readableByToken: Record<string, string[]>): GitHubClient {
  return {
    listAccessibleRepositories: async () => {
      throw new Error("not used");
    },
    getRepositoryByFullName: async (token, owner, name) => {
      const fullName = `${owner}/${name}`.toLowerCase();
      const allowed = token ? (readableByToken[token] ?? []) : [];
      if (!allowed.includes(fullName)) {
        throw new ServiceError("NOT_FOUND", 404, "Repository not found on GitHub.");
      }
      return {
        externalId: "1",
        owner,
        name,
        fullName,
        description: null,
        visibility: "PRIVATE",
        defaultBranch: "main",
        url: `https://github.com/${fullName}`,
      };
    },
    getRepositoryById: async (token, externalId) => {
      const allowed = token ? (readableByToken[token] ?? []) : [];
      if (!allowed.includes(externalId)) {
        throw new ServiceError("NOT_FOUND", 404, "Repository not found on GitHub.");
      }
      return {
        externalId,
        owner: "acme",
        name: "secret-repo",
        fullName: "acme/secret-repo",
        description: null,
        visibility: "PRIVATE",
        defaultBranch: "main",
        url: "https://github.com/acme/secret-repo",
      };
    },
  };
}

describe("repository-access-service", () => {
  it("verifies public access without OAuth, including after an optional OAuth token is revoked", async () => {
    clearRepositoryAccessCache();
    const tokensSeen: Array<string | null> = [];
    const githubClient: GitHubClient = {
      listAccessibleRepositories: async () => { throw new Error("unused"); },
      getRepositoryByFullName: async () => { throw new Error("unused"); },
      getRepositoryById: async (token) => {
        tokensSeen.push(token);
        if (token !== null) {
          throw new ServiceError("UNAUTHORIZED", 401, "Revoked");
        }
        return {
          externalId: "public-1",
          owner: "vercel",
          name: "next.js",
          fullName: "vercel/next.js",
          description: null,
          visibility: "PUBLIC",
          defaultBranch: "canary",
          url: "https://github.com/vercel/next.js",
        };
      },
    };

    const result = await filterReadableRepositoriesForUser(
      USER_B,
      [{
        id: "repo_public",
        owner: "vercel",
        name: "next.js",
        fullName: "vercel/next.js",
        externalId: "public-1",
        visibility: "PUBLIC",
      }],
      {
        getAccessToken: async () => "expired-token",
        githubClient,
        skipCache: true,
      },
    );

    assert.deepEqual(tokensSeen, ["expired-token", null]);
    assert.deepEqual(result.repositories.map((repository) => repository.id), ["repo_public"]);
  });

  it("prevents User B from seeing User A's GitHub repositories in the same workspace", async () => {
    clearRepositoryAccessCache();
    const now = new Date();
    const mockDb = {
      workspace: {
        findUnique: async () => ({ defaultRepositoryId: null }),
      },
      workspaceMember: {
        findUnique: async ({
          where,
        }: {
          where: { workspaceId_userId: { workspaceId: string; userId: string } };
        }) => ({
          id: `mem_${where.workspaceId_userId.userId}`,
          workspaceId: WS_ID,
          userId: where.workspaceId_userId.userId,
          role: "MEMBER",
        }),
      },
      repository: {
        findMany: async () => [
          {
            id: "repo_a_private",
            workspaceId: WS_ID,
            provider: "GITHUB",
            externalId: null,
            owner: "acme",
            name: "alpha-private",
            fullName: "acme/alpha-private",
            defaultBranch: "main",
            visibility: "PRIVATE",
            indexingStatus: "READY",
            currentRevisionId: null,
            lastIndexedAt: now,
            createdAt: now,
            updatedAt: now,
            _count: { revisions: 1, graphNodes: 10, investigations: 0 },
          },
          {
            id: "repo_shared",
            workspaceId: WS_ID,
            provider: "GITHUB",
            externalId: null,
            owner: "acme",
            name: "shared-docs",
            fullName: "acme/shared-docs",
            defaultBranch: "main",
            visibility: "PRIVATE",
            indexingStatus: "READY",
            currentRevisionId: null,
            lastIndexedAt: now,
            createdAt: now,
            updatedAt: now,
            _count: { revisions: 1, graphNodes: 5, investigations: 0 },
          },
        ],
      },
    } as never;

    const githubClient = createStubGitHubClient({
      token_a: ["acme/alpha-private", "acme/shared-docs"],
      token_b: ["acme/shared-docs"],
    });

    const getAccessToken = async (userId: string) =>
      userId === USER_A ? "token_a" : "token_b";

    const userARepos = await listRepositoriesForWorkspace(USER_A, WS_ID, mockDb, {
      getAccessToken,
      githubClient,
      skipCache: true,
    });
    assert.deepEqual(
      userARepos.map((r) => r.fullName),
      ["acme/alpha-private", "acme/shared-docs"],
    );

    const userBRepos = await listRepositoriesForWorkspace(USER_B, WS_ID, mockDb, {
      getAccessToken,
      githubClient,
      skipCache: true,
    });
    assert.deepEqual(
      userBRepos.map((r) => r.fullName),
      ["acme/shared-docs"],
    );
  });

  it("flags githubAccessRevoked and returns empty list when token is missing or revoked", async () => {
    clearRepositoryAccessCache();
    const result = await filterReadableRepositoriesForUser(
      USER_B,
      [
        {
          id: "repo_1",
          owner: "acme",
          name: "alpha-private",
          fullName: "acme/alpha-private",
        },
      ],
      {
        getAccessToken: async () => {
          throw new ServiceError("UNAUTHORIZED", 401, "Revoked");
        },
        skipCache: true,
      },
    );

    assert.equal(result.repositories.length, 0);
    assert.equal(result.githubAccessRevoked, true);
  });

  it("does not allow a spoofed record with a cached fullName to bypass a denied externalId", async () => {
    clearRepositoryAccessCache();
    const githubClient = createStubGitHubClient({
      token_a: ["100", "acme/shared-docs"],
    });
    const getAccessToken = async () => "token_a";

    const realRepo = {
      id: "repo_real",
      owner: "acme",
      name: "shared-docs",
      fullName: "acme/shared-docs",
      externalId: "100",
    };
    const spoofedRepo = {
      id: "repo_spoofed",
      owner: "acme",
      name: "shared-docs",
      fullName: "acme/shared-docs",
      externalId: "999",
    };

    const first = await filterReadableRepositoriesForUser(USER_A, [realRepo], {
      getAccessToken,
      githubClient,
    });
    assert.deepEqual(first.repositories.map((r) => r.id), ["repo_real"]);

    const second = await filterReadableRepositoriesForUser(USER_A, [spoofedRepo], {
      getAccessToken,
      githubClient,
    });
    assert.deepEqual(second.repositories, []);
  });

  it("does not cache transient GitHub errors (429, 5xx, network) as denials and reports githubUnavailable", async () => {
    clearRepositoryAccessCache();
    let attempt = 0;
    const repo = {
      id: "repo_flaky",
      owner: "acme",
      name: "flaky",
      fullName: "acme/flaky",
      externalId: "777",
    };

    const githubClient: GitHubClient = {
      listAccessibleRepositories: async () => { throw new Error("unused"); },
      getRepositoryByFullName: async () => { throw new Error("unused"); },
      getRepositoryById: async () => {
        attempt += 1;
        if (attempt === 1) throw new ServiceError("RATE_LIMITED", 429, "Rate limited");
        if (attempt === 2) throw new ServiceError("BAD_GATEWAY", 502, "GitHub 502");
        if (attempt === 3) throw new Error("ECONNRESET");
        return {
          externalId: "777",
          owner: "acme",
          name: "flaky",
          fullName: "acme/flaky",
          description: null,
          visibility: "PUBLIC",
          defaultBranch: "main",
          url: "https://github.com/acme/flaky",
        };
      },
    };

    for (const expectedAttempts of [1, 2, 3]) {
      const failed = await filterReadableRepositoriesForUser(USER_A, [repo], {
        getAccessToken: async () => "token_a",
        githubClient,
      });
      assert.equal(attempt, expectedAttempts);
      assert.equal(failed.repositories.length, 0);
      assert.equal(failed.githubUnavailable, true);
    }

    const recovered = await filterReadableRepositoriesForUser(USER_A, [repo], {
      getAccessToken: async () => "token_a",
      githubClient,
    });
    assert.equal(attempt, 4);
    assert.equal(recovered.githubUnavailable, false);
    assert.deepEqual(recovered.repositories.map((r) => r.id), ["repo_flaky"]);
  });
});
