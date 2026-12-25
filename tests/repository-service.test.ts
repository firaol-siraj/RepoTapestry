import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Prisma,
  type IndexingStatus,
  type RepositoryProvider,
  type RepositoryVisibility,
  type WorkspaceRole,
} from "../src/generated/prisma/client";
import { ZodError } from "zod";
import { ServiceError } from "../src/lib/services/errors";
import {
  deleteRepository,
  getRepositoryForWorkspace,
  listNonPublicRepositories,
  listRepositoriesForWorkspace,
  listRepositoriesNeedingIdentityVerification,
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
  syncUserId?: string | null;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  trackedBranchOverride?: string | null;
  aiExcluded?: boolean;
  visibility: RepositoryVisibility;
  indexingStatus: IndexingStatus;
  indexingError?: string | null;
  currentRevisionId: string | null;
  lastIndexedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function createMockRepositoryDb(initialMembers: MockMember[], initialRepos: MockRepository[] = []) {
  let seq = 1;
  const members = [...initialMembers];
  const repositories: MockRepository[] = [...initialRepos];
  const operationLog: string[] = [];

  const nextId = (prefix: string) => `${prefix}_${seq++}`;

  const seedRepo = (input: {
    workspaceId: string;
    owner: string;
    name: string;
    externalId?: string | null;
    syncUserId?: string | null;
    defaultBranch?: string;
    visibility?: RepositoryVisibility;
  }): MockRepository => {
    const now = new Date();
    const row: MockRepository = {
      id: nextId("repo"),
      workspaceId: input.workspaceId,
      provider: "GITHUB",
      externalId: input.externalId === undefined ? "100" : input.externalId,
      syncUserId: input.syncUserId === undefined ? "user_owner_a" : input.syncUserId,
      owner: input.owner,
      name: input.name,
      fullName: `${input.owner}/${input.name}`.toLowerCase(),
      defaultBranch: input.defaultBranch ?? "main",
      trackedBranchOverride: null,
      aiExcluded: false,
      visibility: input.visibility ?? "PUBLIC",
      indexingStatus: "PENDING",
      indexingError: null,
      currentRevisionId: null,
      lastIndexedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    repositories.push(row);
    return row;
  };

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
      findMany: async ({ where }: { where?: { workspaceId?: string; visibility?: { not: RepositoryVisibility } } } = {}) => {
        return repositories
          .filter((r) => (!where?.workspaceId || r.workspaceId === where.workspaceId) && (!where?.visibility?.not || r.visibility !== where.visibility.not))
          .map((r) => ({
            ...r,
            currentRevision: null,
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
          aiExcluded?: boolean;
          trackedBranchOverride?: string | null;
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
        if (data.aiExcluded !== undefined) repo.aiExcluded = data.aiExcluded;
        if (data.trackedBranchOverride !== undefined) repo.trackedBranchOverride = data.trackedBranchOverride;
        repo.updatedAt = new Date();
        return {
          ...repo,
          currentRevision: null,
          _count: { revisions: 1, graphNodes: 2, graphEdges: 3, investigations: 1 },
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
    seedRepo,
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

  it("enforces workspace isolation and prevents cross-workspace IDOR on get/update/delete", async () => {
    const { db, seedRepo } = createMockRepositoryDb(baseMembers);
    const repo = seedRepo({ workspaceId: WS_A, owner: "prisma", name: "prisma" });

    // MEMBER in WS_A can list and view
    const allowAccessDeps = {
      skipCache: true,
      getAccessToken: async () => "stub-token",
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryById: async (_token: string, externalId: string) => ({
          externalId,
          owner: "prisma",
          name: "prisma",
          fullName: "prisma/prisma",
          description: null,
          visibility: "PUBLIC" as const,
          defaultBranch: "main",
          url: "https://github.com/prisma/prisma",
        }),
        getRepositoryByFullName: async () => { throw new Error("unused"); },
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
          { aiExcluded: true },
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
    const { db, seedRepo } = createMockRepositoryDb(baseMembers);
    const readableRepo = seedRepo({ workspaceId: WS_A, owner: "acme", name: "readable", externalId: "101" });
    const unreadableRepo = seedRepo({ workspaceId: WS_A, owner: "acme", name: "private-to-another-member", externalId: "102" });
    const accessDeps = {
      skipCache: true,
      getAccessToken: async () => "member-token",
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryById: async (_token: string, externalId: string) => {
          if (externalId === "102") {
            throw new ServiceError("NOT_FOUND", 404, "Not readable by this GitHub user.");
          }
          return {
            externalId,
            owner: "acme",
            name: "readable",
            fullName: "acme/readable",
            description: null,
            visibility: "PUBLIC" as const,
            defaultBranch: "main",
            url: "https://github.com/acme/readable",
          };
        },
        getRepositoryByFullName: async () => { throw new Error("unused"); },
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
        getRepositoryById: async () => {
          throw new ServiceError("NOT_FOUND", 404, "Not readable by this GitHub user.");
        },
      },
    };
    await assert.rejects(
      () => getRepositoryForWorkspace(MEMBER_A, WS_A, readableRepo.id, db, noRepositoryAccessDeps),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "NOT_FOUND" && error.statusCode === 404,
    );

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
    const { db, seedRepo } = createMockRepositoryDb(baseMembers);
    const repo = seedRepo({ workspaceId: WS_A, owner: "acme", name: "access-check-failure", externalId: "103", visibility: "PRIVATE" });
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
          getRepositoryById: async () => { throw new ServiceError("BAD_GATEWAY", 502, "GitHub is unavailable"); },
          getRepositoryByFullName: async () => { throw new Error("unused"); },
        },
      }),
      (error: unknown) =>
        error instanceof ServiceError && error.code === "BAD_GATEWAY" && error.statusCode === 502,
    );
  });

  it("rejects identity changes in updateRepository, updates settings, and lists legacy audit records", async () => {
    const { db, operationLog, seedRepo } = createMockRepositoryDb(baseMembers);
    const repo = seedRepo({ workspaceId: WS_A, owner: "acme", name: "core", externalId: "200" });
    seedRepo({ workspaceId: WS_A, owner: "acme", name: "legacy-null-sync", externalId: null, syncUserId: null, visibility: "PRIVATE" });

    // MEMBER cannot update or delete
    await assert.rejects(
      () => updateRepository(MEMBER_A, WS_A, repo.id, { aiExcluded: true }, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );
    await assert.rejects(
      () => deleteRepository(MEMBER_A, WS_A, repo.id, db),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );

    // PATCH must reject owner/name/defaultBranch/visibility overrides
    await assert.rejects(
      () => updateRepository(ADMIN_A, WS_A, repo.id, { owner: "evil", name: "hacked", visibility: "PUBLIC" }, db),
      ZodError,
    );

    // ADMIN can update allowed settings
    const updated = await updateRepository(
      ADMIN_A,
      WS_A,
      repo.id,
      { aiExcluded: true, trackedBranchOverride: "develop" },
      db,
    );
    assert.equal(updated.aiExcluded, true);
    assert.equal(updated.fullName, "acme/core");

    // Read-only audit queries surface legacy records without deleting them
    const needingVerification = await listRepositoriesNeedingIdentityVerification(WS_A, db as never);
    assert.equal(needingVerification.length, 1);
    assert.equal(needingVerification[0]?.fullName, "acme/legacy-null-sync");

    const nonPublic = await listNonPublicRepositories(WS_A, db as never);
    assert.equal(nonPublic.length, 1);
    assert.equal(nonPublic[0]?.visibility, "PRIVATE");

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
  });
});
