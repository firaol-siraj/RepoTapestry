import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RE2JS } from "re2js";
import { ServiceError } from "../src/lib/services/errors";
import { clearRepositoryAccessCache } from "../src/lib/services/repository-access-service";
import {
  buildTrimmedSnippet,
  compileSafeRegex,
  getFilePreviewForUser,
  getSearchFacetsForUser,
  parseSearchInput,
  searchCodeForUser,
} from "../src/lib/services/code-search-service";
import type { GitHubClient } from "../src/lib/integrations/github-client";

function createStubGitHubClient(readableByToken: Record<string, string[]>): GitHubClient {
  return {
    listAccessibleRepositories: async () => {
      throw new Error("unused");
    },
    getRepositoryByFullName: async (token, owner, name) => {
      const fullName = `${owner}/${name}`.toLowerCase();
      const allowed = token ? (readableByToken[token] ?? []) : [];
      if (!allowed.includes(fullName)) {
        throw new ServiceError("NOT_FOUND", 404, "Not found");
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
    getRepositoryById: async () => {
      throw new Error("unused");
    },
  };
}

describe("code-search-service", () => {
  it("parses inline repo/lang/path/branch filters and trims long snippets around first match", () => {
    const parsed = parseSearchInput("lang:TypeScript repo:acme/checkout path:src/webhooks verifyStripeSignature", {
      repos: [],
      langs: [],
      path: "",
      branch: "",
    });
    assert.equal(parsed.term, "verifyStripeSignature");
    assert.deepEqual(parsed.langs, ["typescript"]);
    assert.deepEqual(parsed.repos, ["acme/checkout"]);
    assert.equal(parsed.path, "src/webhooks");

    const longLine = "    " + "a".repeat(80) + " verifyStripeSignature " + "b".repeat(80);
    const matchStart = longLine.indexOf("verifyStripeSignature");
    const trimmed = buildTrimmedSnippet(longLine, [[matchStart, matchStart + 21]]);
    assert.ok(trimmed.snippet.includes("verifyStripeSignature"));
    assert.ok(trimmed.snippet.length <= 145);
    assert.equal(trimmed.ranges.length, 1);
  });

  it("rejects invalid or unsupported RE2 regexes and safely compiles nested quantifiers", () => {
    assert.throws(
      () => compileSafeRegex("(?=foo)bar", false),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 400,
    );
    assert.throws(
      () => compileSafeRegex("[unclosed", false),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 400,
    );
    const nested = compileSafeRegex("(a+)+!", false);
    assert.ok(nested instanceof RE2JS);
    assert.equal(nested.test("a".repeat(2000)), false);
    const valid = compileSafeRegex("verifyStripe\\w+", false);
    assert.ok(valid instanceof RE2JS);
  });

  it("enforces per-user GitHub authorization on search, preview, and facets", async () => {
    clearRepositoryAccessCache();
    const now = new Date();

    const mockDb = {
      workspace: {
        findMany: async () => [
          {
            id: "ws_1",
            name: "acme-eng",
            slug: "acme-eng",
            createdAt: now,
            updatedAt: now,
            members: [{ role: "MEMBER" }],
            _count: { members: 2, repositories: 2 },
          },
        ],
      },
      repository: {
        findMany: async () => [
          {
            id: "repo_secret",
            workspaceId: "ws_1",
            owner: "acme",
            name: "secret-billing",
            fullName: "acme/secret-billing",
            defaultBranch: "main",
            indexingStatus: "READY",
            contentIndexedAt: now,
            contentCommitSha: "abc1234",
            currentRevision: { commitSha: "abc1234", branch: "main", indexedAt: now },
          },
          {
            id: "repo_public",
            workspaceId: "ws_1",
            owner: "acme",
            name: "checkout-gateway",
            fullName: "acme/checkout-gateway",
            defaultBranch: "main",
            indexingStatus: "READY",
            contentIndexedAt: now,
            contentCommitSha: "c91e4a2",
            currentRevision: { commitSha: "c91e4a2", branch: "main", indexedAt: now },
          },
        ],
      },
      repositoryFile: {
        findMany: async ({ where }: { where: { repositoryId?: { in: string[] } } }) => {
          const allowedIds = where.repositoryId?.in ?? [];
          const all = [
            {
              id: "f1",
              repositoryId: "repo_secret",
              commitSha: "abc1234",
              filePath: "src/secret.ts",
              language: "typescript",
              content: "export function verifyStripeSignature() {}",
            },
            {
              id: "f2",
              repositoryId: "repo_public",
              commitSha: "c91e4a2",
              filePath: "src/webhooks/stripe.ts",
              language: "typescript",
              content: "export function verifyStripeSignature(payload: Buffer) {}",
            },
          ];
          return all.filter((f) => allowedIds.includes(f.repositoryId));
        },
        findUnique: async () => ({
          filePath: "src/secret.ts",
          language: "typescript",
          commitSha: "abc1234",
          lineCount: 1,
          content: "secret",
        }),
      },
      graphNode: {
        findMany: async () => [
          {
            repositoryId: "repo_public",
            filePath: "src/webhooks/stripe.ts",
            name: "verifyStripeSignature",
            startLine: 1,
          },
        ],
      },
    } as never;

    const githubClient = createStubGitHubClient({
      token_b: ["acme/checkout-gateway"],
    });

    const deps = {
      db: mockDb,
      getAccessToken: async () => "token_b",
      githubClient,
      skipCache: true,
    };

    const searchResult = await searchCodeForUser(
      "user_b",
      { q: "verifyStripeSignature", scope: "all" },
      deps,
    );
    assert.equal(searchResult.totalFiles, 1);
    assert.equal(searchResult.groups[0]?.repo, "acme/checkout-gateway");
    assert.equal(searchResult.groups[0]?.matches[0]?.isDefinition, true);

    const facets = await getSearchFacetsForUser("user_b", undefined, deps);
    assert.deepEqual(
      facets.repositories.map((r) => r.fullName),
      ["acme/checkout-gateway"],
    );

    await assert.rejects(
      () =>
        getFilePreviewForUser(
          "user_b",
          { repo: "acme/secret-billing", path: "src/secret.ts", line: 1 },
          deps,
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );
  });
});
