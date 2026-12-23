import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Prisma,
  type IndexingStatus,
  type RepositoryProvider,
  type RepositoryVisibility,
  type WorkspaceRole,
} from "../src/generated/prisma/client";
import { ServiceError } from "../src/lib/services/errors";
import {
  createRepository,
  deleteRepository,
  getRepositoryForWorkspace,
  listRepositoriesForWorkspace,
  updateRepository,
} from "../src/lib/services/repository-service";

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

function createMockRepositoryDb(initialMembers: MockMember[]) {
  let seq = 1;
  const members = [...initialMembers];
  const repositories: MockRepository[] = [];
  const operationLog: string[] = [];

  const nextId = (prefix: string) => `${prefix}_${seq++}`;

  const client = {
    $queryRaw: async () => [],
    workspace: {
      findUnique: async () => ({ defaultRepositoryId: null }),
      updateMany: async () => ({ count: 0 }),
    },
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
      findMany: async ({ where }: { where: { workspaceId: string } }) => {
        return repositories
          .filter((r) => r.workspaceId === where.workspaceId)
          .map((r) => ({
            ...r,
            _count: { revisions: 1, graphNodes: 2, investigations: 1 },
          }));
      },
      findUnique: async ({
        where,
      }: {
        where: { id_workspaceId: { id: string; workspaceId: string } };
      }) => {
        const { id, workspaceId } = where.id_workspaceId;
        const repo = repositories.find(
          (r) => r.id === id && r.workspaceId === workspaceId,
        );
        if (!repo) return null;
        return {
          ...repo,
          currentRevision: null,
          _count: {
            revisions: 1,
            graphNodes: 2,
            graphEdges: 3,
            investigations: 1,
          },
        };
      },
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
        if (
          repositories.some(
            (r) =>
              r.workspaceId === data.workspaceId &&
              r.provider === data.provider &&
              r.fullName === data.fullName,
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError(
            "Unique constraint failed",
            { code: "P2002", clientVersion: "7.10.1" },
          );
        }
        const now = new Date();
        const repo: MockRepository = {
          id: nextId("repo"),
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
        repositories.push(repo);
        return repo;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id_workspaceId: { id: string; workspaceId: string } };
        data: {
          owner?: string;
          name?: string;
          fullName?: string;
          defaultBranch?: string;
          visibility?: RepositoryVisibility;
        };
      }) => {
        const { id, workspaceId } = where.id_workspaceId;
        const repo = repositories.find(
          (r) => r.id === id && r.workspaceId === workspaceId,
        );
        if (!repo) {
          throw new Prisma.PrismaClientKnownRequestError("Not found", {
            code: "P2025",
            clientVersion: "7.10.1",
          });
        }
        if (
          data.fullName !== undefined &&
          repositories.some(
            (r) =>
              r.workspaceId === workspaceId &&
              r.provider === repo.provider &&
              r.fullName === data.fullName &&
              r.id !== id,
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError(
            "Unique constraint failed",
            { code: "P2002", clientVersion: "7.10.1" },
          );
        }
        if (data.owner !== undefined) repo.owner = data.owner;
        if (data.name !== undefined) repo.name = data.name;
        if (data.fullName !== undefined) repo.fullName = data.fullName;
        if (data.defaultBranch !== undefined)
          repo.defaultBranch = data.defaultBranch;
        if (data.visibility !== undefined) repo.visibility = data.visibility;
        repo.updatedAt = new Date();
        return {
          ...repo,
          currentRevision: null,
          _count: {
            revisions: 0,
            graphNodes: 0,
            graphEdges: 0,
            investigations: 0,
          },
        };
      },
      updateMany: async () => {
        operationLog.push("repository.clearCurrentRevision");
        return { count: 1 };
      },
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        operationLog.push("repository.deleteMany");
        for (const targetId of where.id.in) {
          const idx = repositories.findIndex((r) => r.id === targetId);
          if (idx !== -1) repositories.splice(idx, 1);
        }
        return { count: where.id.in.length };
      },
    },
    investigation: {
      deleteMany: async () => {
        operationLog.push("investigation.deleteMany");
        return { count: 1 };
      },
    },
    graphSnapshot: {
      deleteMany: async () => {
        operationLog.push("graphSnapshot.deleteMany");
        return { count: 1 };
      },
    },
    graphChange: {
      deleteMany: async () => {
        operationLog.push("graphChange.deleteMany");
        return { count: 1 };
      },
    },
    graphEdge: {
      deleteMany: async () => {
        operationLog.push("graphEdge.deleteMany");
        return { count: 1 };
      },
    },
    graphNode: {
      deleteMany: async () => {
        operationLog.push("graphNode.deleteMany");
        return { count: 1 };
      },
    },
    repositoryRevision: {
      deleteMany: async () => {
        operationLog.push("repositoryRevision.deleteMany");
        return { count: 1 };
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(client),
  };

  return {
    db: client as unknown as Parameters<typeof updateRepository>[4],
    operationLog,
  };
}

describe("repository-service", () => {
  const WS_A = "ws_a";
  const WS_B = "ws_b";
  const OWNER_A = "user_owner_a";
  const ADMIN_A = "user_admin_a";
  const MEMBER_A = "user_member_a";
  const OWNER_B = "user_owner_b";

  const baseMembers: MockMember[] = [
    { id: "m1", workspaceId: WS_A, userId: OWNER_A, role: "OWNER" },
    { id: "m2", workspaceId: WS_A, userId: ADMIN_A, role: "ADMIN" },
    { id: "m3", workspaceId: WS_A, userId: MEMBER_A, role: "MEMBER" },
    { id: "m4", workspaceId: WS_B, userId: OWNER_B, role: "OWNER" },
  ];

  it("creates repositories for OWNER/ADMIN, rejects MEMBER/non-member, and prevents duplicates", async () => {
    const { db } = createMockRepositoryDb(baseMembers);

    const created = await createRepository(
      ADMIN_A,
      WS_A,
      { owner: "Vercel", name: "Next.js", defaultBranch: "canary", visibility: "PUBLIC" },
      db,
    );
    assert.equal(created.fullName, "vercel/next.js");
    assert.equal(created.defaultBranch, "canary");
    assert.equal(created.visibility, "PUBLIC");

    // Case-variant duplicate is rejected with 409
    await assert.rejects(
      () => createRepository(OWNER_A, WS_A, { owner: "vercel", name: "next.js" }, db),
      (err: unknown) =>
        err instanceof ServiceError && err.code === "CONFLICT" && err.statusCode === 409,
    );

    // MEMBER cannot create
    await assert.rejects(
      () => createRepository(MEMBER_A, WS_A, { owner: "prisma", name: "prisma" }, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );

    // Non-member cannot create
    await assert.rejects(
      () => createRepository(OWNER_B, WS_A, { owner: "prisma", name: "prisma" }, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );
  });

  it("enforces workspace isolation and prevents cross-workspace IDOR on get/update/delete", async () => {
    const { db } = createMockRepositoryDb(baseMembers);
    const repo = await createRepository(
      OWNER_A,
      WS_A,
      { owner: "prisma", name: "prisma" },
      db,
    );

    // MEMBER in WS_A can list and view
    const allowAccessDeps = {
      skipCache: true,
      getAccessToken: async () => "stub-token",
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryById: async () => { throw new Error("unused"); },
        getRepositoryByFullName: async (_token: string, owner: string, name: string) => ({
          externalId: "1",
          owner,
          name,
          fullName: `${owner}/${name}`.toLowerCase(),
          description: null,
          visibility: "PRIVATE" as const,
          defaultBranch: "main",
          url: `https://github.com/${owner}/${name}`,
        }),
      },
    };
    const listA = await listRepositoriesForWorkspace(MEMBER_A, WS_A, db, allowAccessDeps);
    assert.equal(listA.length, 1);
    const detailA = await getRepositoryForWorkspace(
      MEMBER_A,
      WS_A,
      repo.id,
      db,
      allowAccessDeps,
    );
    assert.equal(detailA.id, repo.id);

    // OWNER_B cannot access WS_A directly
    await assert.rejects(
      () => listRepositoriesForWorkspace(OWNER_B, WS_A, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );

    // OWNER_B cannot access WS_A's repoId through WS_B (IDOR protection)
    await assert.rejects(
      () => getRepositoryForWorkspace(OWNER_B, WS_B, repo.id, db),
      (err: unknown) =>
        err instanceof ServiceError && err.code === "NOT_FOUND" && err.statusCode === 404,
    );
    await assert.rejects(
      () =>
        updateRepository(
          OWNER_B,
          WS_B,
          repo.id,
          { defaultBranch: "hacked" },
          db,
        ),
      (err: unknown) =>
        err instanceof ServiceError && err.code === "NOT_FOUND" && err.statusCode === 404,
    );
    await assert.rejects(
      () => deleteRepository(OWNER_B, WS_B, repo.id, db),
      (err: unknown) =>
        err instanceof ServiceError && err.code === "NOT_FOUND" && err.statusCode === 404,
    );
  });

  it("returns details only after the requesting member's GitHub access is verified", async () => {
    const { db } = createMockRepositoryDb(baseMembers);
    const readableRepo = await createRepository(
      OWNER_A,
      WS_A,
      { owner: "acme", name: "readable" },
      db,
    );
    const unreadableRepo = await createRepository(
      OWNER_A,
      WS_A,
      { owner: "acme", name: "private-to-another-member" },
      db,
    );
    const accessDeps = {
      skipCache: true,
      getAccessToken: async () => "member-token",
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryById: async () => { throw new Error("unused"); },
        getRepositoryByFullName: async (_token: string, owner: string, name: string) => {
          if (name === "private-to-another-member") {
            throw new ServiceError("NOT_FOUND", 404, "Not readable by this GitHub user.");
          }
          return {
            externalId: "github-readable",
            owner,
            name,
            fullName: `${owner}/${name}`,
            description: null,
            visibility: "PRIVATE" as const,
            defaultBranch: "main",
            url: `https://github.com/${owner}/${name}`,
          };
        },
      },
    };

    const detail = await getRepositoryForWorkspace(
      MEMBER_A,
      WS_A,
      readableRepo.id,
      db,
      accessDeps,
    );
    assert.equal(detail.id, readableRepo.id);
    assert.equal(detail.fullName, "acme/readable");

    const noRepositoryAccessDeps = {
      ...accessDeps,
      githubClient: {
        ...accessDeps.githubClient,
        getRepositoryByFullName: async () => {
          throw new ServiceError("NOT_FOUND", 404, "Not readable by this GitHub user.");
        },
      },
    };
    await assert.rejects(
      () => getRepositoryForWorkspace(MEMBER_A, WS_A, readableRepo.id, db, noRepositoryAccessDeps),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "NOT_FOUND" && error.statusCode === 404,
    );

    // After opening a readable repository, substituting a different repository
    // ID still triggers a separate GitHub check for the new row.
    await assert.rejects(
      () => getRepositoryForWorkspace(MEMBER_A, WS_A, unreadableRepo.id, db, accessDeps),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "NOT_FOUND" && error.statusCode === 404,
    );

    await assert.rejects(
      () => getRepositoryForWorkspace(OWNER_B, WS_A, readableRepo.id, db, accessDeps),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "FORBIDDEN" && error.statusCode === 403,
    );
  });

  it("fails closed when GitHub access is revoked or cannot be checked", async () => {
    const { db } = createMockRepositoryDb(baseMembers);
    const repo = await createRepository(
      OWNER_A,
      WS_A,
      { owner: "acme", name: "access-check-failure" },
      db,
    );
    const accessDeps = {
      skipCache: true,
      getAccessToken: async () => {
        throw new ServiceError("UNAUTHORIZED", 401, "GitHub access revoked.");
      },
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryById: async () => { throw new Error("unused"); },
        getRepositoryByFullName: async () => { throw new Error("unused"); },
      },
    };

    await assert.rejects(
      () => getRepositoryForWorkspace(MEMBER_A, WS_A, repo.id, db, accessDeps),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "NOT_FOUND" && error.statusCode === 404,
    );

    await assert.rejects(
      () => getRepositoryForWorkspace(MEMBER_A, WS_A, repo.id, db, {
        skipCache: true,
        getAccessToken: async () => "member-token",
        githubClient: {
          listAccessibleRepositories: async () => { throw new Error("unused"); },
          getRepositoryById: async () => { throw new Error("unused"); },
          getRepositoryByFullName: async () => { throw new Error("GitHub is unavailable"); },
        },
      }),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "NOT_FOUND" && error.statusCode === 404,
    );
  });

  it("updates repository metadata and safely deletes dependent records in order", async () => {
    const { db, operationLog } = createMockRepositoryDb(baseMembers);
    const repo = await createRepository(
      OWNER_A,
      WS_A,
      { owner: "acme", name: "core" },
      db,
    );

    // MEMBER cannot update or delete
    await assert.rejects(
      () => updateRepository(MEMBER_A, WS_A, repo.id, { defaultBranch: "dev" }, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );
    await assert.rejects(
      () => deleteRepository(MEMBER_A, WS_A, repo.id, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );

    // ADMIN can update metadata
    const updated = await updateRepository(
      ADMIN_A,
      WS_A,
      repo.id,
      { name: "core-api", defaultBranch: "develop", visibility: "INTERNAL" },
      db,
    );
    assert.equal(updated.fullName, "acme/core-api");
    assert.equal(updated.defaultBranch, "develop");
    assert.equal(updated.visibility, "INTERNAL");

    // ADMIN can delete repository and cleans up FK-restricted children in order
    const deleted = await deleteRepository(ADMIN_A, WS_A, repo.id, db);
    assert.equal(deleted.deletedId, repo.id);
    assert.deepEqual(operationLog, [
      "investigation.deleteMany",
      "repository.clearCurrentRevision",
      "graphSnapshot.deleteMany",
      "graphChange.deleteMany",
      "graphEdge.deleteMany",
      "graphNode.deleteMany",
      "repositoryRevision.deleteMany",
      "repository.deleteMany",
    ]);

    const remaining = await listRepositoriesForWorkspace(OWNER_A, WS_A, db, { skipCache: true });
    assert.equal(remaining.length, 0);
  });
});
