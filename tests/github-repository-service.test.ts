import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ZodError } from "zod";
import {
  Prisma,
  type IndexingStatus,
  type RepositoryProvider,
  type RepositoryVisibility,
  type WorkspaceRole,
} from "../src/generated/prisma/client";
import {
  defaultGitHubClient,
  getGitHubRepositoryByFullName,
  getGitHubRepositoryById,
  listAccessibleGitHubRepositories,
  type GitHubClient,
} from "../src/lib/integrations/github-client";
import { ServiceError } from "../src/lib/services/errors";
import {
  getGitHubAccessTokenForUser,
  type GitHubIntegrationDb,
} from "../src/lib/services/github-integration-service";
import {
  discoverGitHubRepositories,
  importGitHubRepositoryToWorkspace,
  syncWorkspaceGitHubRepository,
} from "../src/lib/services/github-repository-service";
import type { PrismaExecutor } from "../src/lib/services/workspace-service";

interface MockMember {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
}

interface MockRepository {
  id: string;
  workspaceId: string;
  provider: RepositoryProvider;
  externalId: string | null;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  visibility: RepositoryVisibility;
  indexingStatus: IndexingStatus;
  currentRevisionId: string | null;
  lastIndexedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockClient {
  $queryRaw: (...args: readonly unknown[]) => Promise<unknown>;
  $transaction: <T>(fn: (tx: MockClient) => Promise<T>) => Promise<T>;
  workspaceMember: {
    findUnique: (args: { where: { workspaceId_userId: { workspaceId: string; userId: string } } }) => Promise<MockMember | null>;
  };
  repository: {
    create: (args: { data: { workspaceId: string; provider: RepositoryProvider; externalId: string | null; owner: string; name: string; fullName: string; defaultBranch: string; visibility: RepositoryVisibility } }) => Promise<MockRepository>;
    findUnique: (args: { where: { id_workspaceId: { id: string; workspaceId: string } } }) => Promise<MockRepository | null>;
    update: (args: { where: { id_workspaceId: { id: string; workspaceId: string } }; data: Partial<MockRepository> }) => Promise<unknown>;
  };
}

function createUniqueConstraintError() {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "7.10.1",
  });
}

function createMockDb(
  initialMembers: MockMember[],
  initialRepositories: MockRepository[] = [],
) {
  let seq = 1;
  const members = [...initialMembers];
  const repositories = [...initialRepositories];

  const client = {} as MockClient;
  Object.assign(client, {
    $queryRaw: async () => [],
    $transaction: async <T>(fn: (tx: MockClient) => Promise<T>) => fn(client),
    workspaceMember: {
      findUnique: async ({
        where,
      }: {
        where: { workspaceId_userId: { workspaceId: string; userId: string } };
      }) => {
        const { workspaceId, userId } = where.workspaceId_userId;
        return (
          members.find(
            (m) => m.workspaceId === workspaceId && m.userId === userId,
          ) ?? null
        );
      },
    },
    repository: {
      create: async ({
        data,
      }: {
        data: {
          workspaceId: string;
          provider: RepositoryProvider;
          externalId: string | null;
          owner: string;
          name: string;
          fullName: string;
          defaultBranch: string;
          visibility: RepositoryVisibility;
        };
      }) => {
        const duplicate = repositories.find(
          (repo) =>
            repo.workspaceId === data.workspaceId &&
            repo.provider === data.provider &&
            (repo.fullName === data.fullName ||
              (data.externalId !== null &&
                repo.externalId === data.externalId)),
        );

        if (duplicate) {
          throw createUniqueConstraintError();
        }

        const now = new Date();
        const created: MockRepository = {
          id: `repo_${seq++}`,
          workspaceId: data.workspaceId,
          provider: data.provider,
          externalId: data.externalId,
          owner: data.owner,
          name: data.name,
          fullName: data.fullName,
          defaultBranch: data.defaultBranch,
          visibility: data.visibility,
          indexingStatus: "PENDING",
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        repositories.push(created);
        return created;
      },
      findUnique: async ({
        where,
      }: {
        where: { id_workspaceId: { id: string; workspaceId: string } };
      }) => {
        const { id, workspaceId } = where.id_workspaceId;
        return (
          repositories.find(
            (repo) => repo.id === id && repo.workspaceId === workspaceId,
          ) ?? null
        );
      },
      update: async ({
        where,
        data,
      }: {
        where: { id_workspaceId: { id: string; workspaceId: string } };
        data: Partial<MockRepository>;
      }) => {
        const { id, workspaceId } = where.id_workspaceId;
        const index = repositories.findIndex(
          (repo) => repo.id === id && repo.workspaceId === workspaceId,
        );
        if (index === -1) {
          throw new Error("Repository not found");
        }

        const current = repositories[index];
        const nextFullName = data.fullName ?? current.fullName;
        const nextExternalId =
          data.externalId !== undefined ? data.externalId : current.externalId;

        const duplicate = repositories.find(
          (repo) =>
            repo.id !== current.id &&
            repo.workspaceId === workspaceId &&
            repo.provider === current.provider &&
            (repo.fullName === nextFullName ||
              (nextExternalId !== null && repo.externalId === nextExternalId)),
        );

        if (duplicate) {
          throw createUniqueConstraintError();
        }

        const updated: MockRepository = {
          ...current,
          ...data,
          updatedAt: new Date(),
        };
        repositories[index] = updated;

        return {
          ...updated,
          currentRevision: updated.currentRevisionId
            ? {
                id: updated.currentRevisionId,
                commitSha: "abc1234",
                branch: updated.defaultBranch,
                indexingStatus: updated.indexingStatus,
                indexedAt: updated.lastIndexedAt,
              }
            : null,
          _count: {
            revisions: 2,
            graphNodes: 15,
            graphEdges: 24,
            investigations: 1,
          },
        };
      },
    },
  });

  return {
    db: client as unknown as PrismaExecutor,
    repositories,
  };
}

describe("github-client", () => {
  it("normalizes repositories and parses pagination Link headers", async () => {
    const fetchMock: typeof fetch = async (input) => {
      assert.match(String(input), /page=2&per_page=10/);
      return new Response(
        JSON.stringify([
          {
            id: 101,
            name: "TapestryCore",
            full_name: "OctoOrg/TapestryCore",
            description: "Core engine",
            private: true,
            visibility: "internal",
            default_branch: "develop",
            html_url: "https://github.com/OctoOrg/TapestryCore",
            owner: { login: "OctoOrg" },
            permissions: { admin: true },
          },
          {
            id: 202,
            name: "PublicDocs",
            full_name: "octocat/PublicDocs",
            description: null,
            private: false,
            default_branch: "",
            html_url: "https://github.com/octocat/PublicDocs",
            owner: { login: "octocat" },
          },
        ]),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<https://api.github.com/user/repos?page=3>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last"',
          },
        },
      );
    };

    const page = await listAccessibleGitHubRepositories("gho_secret_token", {
      page: 2,
      perPage: 10,
      fetchImpl: fetchMock,
    });

    assert.equal(page.page, 2);
    assert.equal(page.perPage, 10);
    assert.equal(page.hasNextPage, true);
    assert.equal(page.nextPage, 3);
    assert.deepEqual(page.repositories, [
      {
        externalId: "101",
        owner: "OctoOrg",
        name: "TapestryCore",
        fullName: "OctoOrg/TapestryCore",
        description: "Core engine",
        visibility: "INTERNAL",
        defaultBranch: "develop",
        url: "https://github.com/OctoOrg/TapestryCore",
      },
      {
        externalId: "202",
        owner: "octocat",
        name: "PublicDocs",
        fullName: "octocat/PublicDocs",
        description: null,
        visibility: "PUBLIC",
        defaultBranch: "main",
        url: "https://github.com/octocat/PublicDocs",
      },
    ]);
  });

  it("maps expired token, rate limit, permission, and not-found responses to ServiceError", async () => {
    const expiredFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
      });

    await assert.rejects(
      () =>
        listAccessibleGitHubRepositories("gho_expired", {
          page: 1,
          perPage: 30,
          fetchImpl: expiredFetch,
        }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "UNAUTHORIZED" &&
        err.statusCode === 401,
    );

    const rateLimitFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: { "x-ratelimit-remaining": "0" },
      });

    await assert.rejects(
      () =>
        getGitHubRepositoryByFullName("gho_valid", "octo", "repo", rateLimitFetch),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "RATE_LIMITED" &&
        err.statusCode === 429,
    );

    const forbiddenFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: "Forbidden" }), {
        status: 403,
        headers: { "x-ratelimit-remaining": "4999" },
      });

    await assert.rejects(
      () => getGitHubRepositoryById("gho_valid", "123", forbiddenFetch),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "FORBIDDEN" &&
        err.statusCode === 403,
    );

    const notFoundFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });

    await assert.rejects(
      () =>
        getGitHubRepositoryByFullName("gho_valid", "octo", "missing", notFoundFetch),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "NOT_FOUND" &&
        err.statusCode === 404,
    );
  });
});

describe("getGitHubAccessTokenForUser", () => {
  it("throws 400 when user has no linked GitHub account", async () => {
    const db: GitHubIntegrationDb = {
      account: {
        findMany: async () => [
          {
            id: "acc_cred",
            providerId: "credential",
            scope: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      },
    };

    await assert.rejects(
      () => getGitHubAccessTokenForUser("user_1", { db }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "BAD_REQUEST" &&
        err.statusCode === 400,
    );
  });

  it("throws 401 when token resolution returns empty", async () => {
    const db: GitHubIntegrationDb = {
      account: {
        findMany: async () => [
          {
            id: "acc_gh",
            providerId: "github",
            scope: "read:user",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      },
    };

    await assert.rejects(
      () =>
        getGitHubAccessTokenForUser("user_1", {
          db,
          resolveToken: async () => null,
        }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "UNAUTHORIZED" &&
        err.statusCode === 401,
    );
  });
});

describe("github-repository-service", () => {
  it("discovers repositories with validated pagination and never exposes tokens", async () => {
    const secretToken = "gho_super_secret_token_do_not_leak";
    const mockClient: GitHubClient = {
      ...defaultGitHubClient,
      listAccessibleRepositories: async (token, opts) => {
        assert.equal(token, secretToken);
        return {
          repositories: [
            {
              externalId: "9001",
              owner: "acme",
              name: "web",
              fullName: "acme/web",
              description: "Web app",
              visibility: "PRIVATE",
              defaultBranch: "main",
              url: "https://github.com/acme/web",
            },
          ],
          page: opts.page,
          perPage: opts.perPage,
          hasNextPage: false,
          nextPage: null,
        };
      },
    };

    const result = await discoverGitHubRepositories(
      "user_1",
      { page: "1", perPage: "25" },
      {
        getAccessToken: async () => secretToken,
        githubClient: mockClient,
      },
    );

    assert.equal(result.repositories.length, 1);
    assert.deepEqual(result.pagination, {
      page: 1,
      perPage: 25,
      hasNextPage: false,
      nextPage: null,
    });
    assert.equal(JSON.stringify(result).includes(secretToken), false);

    await assert.rejects(
      () =>
        discoverGitHubRepositories(
          "user_1",
          { page: 0, perPage: 200 },
          {
            getAccessToken: async () => secretToken,
            githubClient: mockClient,
          },
        ),
      ZodError,
    );
  });

  it("imports a GitHub repository using authoritative GitHub metadata and enforces RBAC & duplicates", async () => {
    const { db } = createMockDb([
      { id: "m1", workspaceId: "ws_1", userId: "admin_1", role: "ADMIN" },
      { id: "m2", workspaceId: "ws_1", userId: "member_1", role: "MEMBER" },
    ]);

    const secretToken = "gho_import_secret";
    const mockClient: GitHubClient = {
      ...defaultGitHubClient,
      getRepositoryByFullName: async (token, owner, name) => {
        assert.equal(token, secretToken);
        assert.equal(owner, "Acme");
        assert.equal(name, "Api");
        return {
          externalId: "4242",
          owner: "Acme",
          name: "Api",
          fullName: "Acme/Api",
          description: "Authoritative description",
          visibility: "PRIVATE",
          defaultBranch: "trunk",
          url: "https://github.com/Acme/Api",
        };
      },
    };

    // MEMBER cannot import
    await assert.rejects(
      () =>
        importGitHubRepositoryToWorkspace(
          "member_1",
          "ws_1",
          { owner: "Acme", name: "Api" },
          { db, getAccessToken: async () => secretToken, githubClient: mockClient },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "FORBIDDEN" &&
        err.statusCode === 403,
    );

    // Non-member cannot import
    await assert.rejects(
      () =>
        importGitHubRepositoryToWorkspace(
          "outsider_1",
          "ws_1",
          { owner: "Acme", name: "Api" },
          { db, getAccessToken: async () => secretToken, githubClient: mockClient },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "FORBIDDEN" &&
        err.statusCode === 403,
    );

    // ADMIN imports successfully with authoritative metadata
    const imported = await importGitHubRepositoryToWorkspace(
      "admin_1",
      "ws_1",
      {
        owner: "Acme",
        name: "Api",
        // Spoofed client fields must be ignored
        visibility: "PUBLIC",
        defaultBranch: "spoofed",
        externalId: "999999",
      },
      { db, getAccessToken: async () => secretToken, githubClient: mockClient },
    );

    assert.equal(imported.externalId, "4242");
    assert.equal(imported.fullName, "acme/api");
    assert.equal(imported.defaultBranch, "trunk");
    assert.equal(imported.visibility, "PRIVATE");
    assert.equal(imported.indexingStatus, "PENDING");
    assert.equal(JSON.stringify(imported).includes(secretToken), false);

    // Duplicate import returns 409 CONFLICT
    await assert.rejects(
      () =>
        importGitHubRepositoryToWorkspace(
          "admin_1",
          "ws_1",
          { owner: "Acme", name: "Api" },
          { db, getAccessToken: async () => secretToken, githubClient: mockClient },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CONFLICT" &&
        err.statusCode === 409,
    );
  });

  it("synchronizes renamed repository by externalId without overwriting indexing fields and enforces cross-workspace isolation", async () => {
    const indexedAt = new Date("2026-12-10T15:00:00.000Z");
    const { db, repositories } = createMockDb(
      [
        { id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" },
        { id: "m2", workspaceId: "ws_1", userId: "member_1", role: "MEMBER" },
        { id: "m3", workspaceId: "ws_2", userId: "owner_1", role: "OWNER" },
      ],
      [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "555",
          owner: "old-org",
          name: "old-name",
          fullName: "old-org/old-name",
          defaultBranch: "master",
          visibility: "PRIVATE",
          indexingStatus: "READY",
          currentRevisionId: "rev_99",
          lastIndexedAt: indexedAt,
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
          updatedAt: new Date("2026-12-01T00:00:00.000Z"),
        },
      ],
    );

    const secretToken = "gho_sync_secret";
    const mockClient: GitHubClient = {
      ...defaultGitHubClient,
      getRepositoryById: async (token, externalId) => {
        assert.equal(token, secretToken);
        assert.equal(externalId, "555");
        return {
          externalId: "555",
          owner: "new-org",
          name: "new-name",
          fullName: "new-org/new-name",
          description: "Renamed",
          visibility: "PUBLIC",
          defaultBranch: "main",
          url: "https://github.com/new-org/new-name",
        };
      },
    };

    // Cross-workspace IDOR attempt (repo_1 belongs to ws_1, not ws_2)
    await assert.rejects(
      () =>
        syncWorkspaceGitHubRepository("owner_1", "ws_2", "repo_1", {
          db,
          getAccessToken: async () => secretToken,
          githubClient: mockClient,
        }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "NOT_FOUND" &&
        err.statusCode === 404,
    );

    // MEMBER cannot sync
    await assert.rejects(
      () =>
        syncWorkspaceGitHubRepository("member_1", "ws_1", "repo_1", {
          db,
          getAccessToken: async () => secretToken,
          githubClient: mockClient,
        }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "FORBIDDEN" &&
        err.statusCode === 403,
    );

    // OWNER syncs and preserves indexing fields
    const synced = await syncWorkspaceGitHubRepository(
      "owner_1",
      "ws_1",
      "repo_1",
      {
        db,
        getAccessToken: async () => secretToken,
        githubClient: mockClient,
      },
    );

    assert.equal(synced.owner, "new-org");
    assert.equal(synced.name, "new-name");
    assert.equal(synced.fullName, "new-org/new-name");
    assert.equal(synced.defaultBranch, "main");
    assert.equal(synced.visibility, "PUBLIC");
    assert.equal(synced.indexingStatus, "READY");
    assert.equal(synced.currentRevisionId, "rev_99");
    assert.equal(synced.lastIndexedAt?.toISOString(), indexedAt.toISOString());
    assert.equal(synced.revisionCount, 2);
    assert.equal(JSON.stringify(synced).includes(secretToken), false);

    // If GitHub returns 404 on subsequent sync, DB record remains intact
    const deletedClient: GitHubClient = {
      ...defaultGitHubClient,
      getRepositoryById: async () => {
        throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
      },
    };

    await assert.rejects(
      () =>
        syncWorkspaceGitHubRepository("owner_1", "ws_1", "repo_1", {
          db,
          getAccessToken: async () => secretToken,
          githubClient: deletedClient,
        }),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "NOT_FOUND" &&
        err.statusCode === 404,
    );
    assert.equal(repositories[0].fullName, "new-org/new-name");
  });
});
