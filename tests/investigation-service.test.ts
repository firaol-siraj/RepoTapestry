import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ServiceError } from "../src/lib/services/errors";
import { getInvestigationForWorkspace } from "../src/lib/services/investigation-service";
import { clearRepositoryAccessCache } from "../src/lib/services/repository-access-service";
import type { GitHubClient } from "../src/lib/integrations/github-client";

describe("getInvestigationForWorkspace authorization", () => {
  it("hides investigation when workspace member lacks GitHub read access to the repository", async () => {
    clearRepositoryAccessCache();
    const now = new Date();
    const mockDb = {
      workspaceMember: {
        findUnique: async () => ({
          id: "mem_b",
          workspaceId: "ws_1",
          userId: "user_b",
          role: "MEMBER",
        }),
      },
      investigation: {
        findFirst: async () => ({
          id: "inv_1",
          workspaceId: "ws_1",
          repositoryId: "repo_secret",
          title: "Where are secrets stored?",
          status: "ANSWERED",
          createdAt: now,
          updatedAt: now,
          repository: {
            id: "repo_secret",
            owner: "acme",
            name: "secret-repo",
            fullName: "acme/secret-repo",
            externalId: null,
          },
          messages: [],
        }),
      },
    } as never;

    const githubClient: GitHubClient = {
      listAccessibleRepositories: async () => {
        throw new Error("unused");
      },
      getRepositoryById: async () => {
        throw new Error("unused");
      },
      getRepositoryByFullName: async (token, owner, name) => {
        if (token === "token_a") {
          return {
            externalId: "1",
            owner,
            name,
            fullName: `${owner}/${name}`,
            description: null,
            visibility: "PRIVATE",
            defaultBranch: "main",
            url: `https://github.com/${owner}/${name}`,
          };
        }
        throw new ServiceError("NOT_FOUND", 404, "Not found");
      },
    };

    const allowed = await getInvestigationForWorkspace("user_a", "ws_1", "inv_1", {
      db: mockDb,
      getAccessToken: async () => "token_a",
      githubClient,
      skipCache: true,
    });
    assert.equal(allowed.id, "inv_1");

    await assert.rejects(
      () =>
        getInvestigationForWorkspace("user_b", "ws_1", "inv_1", {
          db: mockDb,
          getAccessToken: async () => "token_b",
          githubClient,
          skipCache: true,
        }),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );
  });
});
