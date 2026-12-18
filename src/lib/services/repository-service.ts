import "server-only";
import type {
  IndexingStatus,
  RepositoryProvider,
  RepositoryVisibility,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import {
  filterReadableRepositoriesForUser,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import {
  deleteRepositoriesWithDependencies,
  isUniqueConstraintError,
  requireWorkspaceMembership,
  type PrismaExecutor,
} from "@/lib/services/workspace-service";
import {
  createRepositorySchema,
  updateRepositorySchema,
} from "@/lib/validation/workspace";

export type RepositorySummary = {
  id: string;
  workspaceId: string;
  provider: RepositoryProvider;
  externalId: string | null;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  visibility: RepositoryVisibility;
  aiExcluded: boolean;
  indexingStatus: IndexingStatus;
  currentRevisionId: string | null;
  lastIndexedAt: Date | null;
  revisionCount: number;
  graphNodeCount: number;
  investigationCount: number;
  createdAt: Date;
  updatedAt: Date;
};

export type RepositoryDetail = RepositorySummary & {
  graphEdgeCount: number;
  currentRevision: {
    id: string;
    commitSha: string;
    branch: string | null;
    indexingStatus: IndexingStatus;
    indexedAt: Date | null;
  } | null;
};

function buildFullName(owner: string, name: string): string {
  return `${owner}/${name}`.toLowerCase();
}

export async function listRepositoriesForWorkspace(
  actorUserId: string,
  workspaceId: string,
  db: PrismaExecutor = prisma,
  accessDeps?: RepositoryAccessDeps,
): Promise<RepositorySummary[]> {
  await requireWorkspaceMembership(db, actorUserId, workspaceId);

  const repositories = await db.repository.findMany({
    where: { workspaceId },
    include: {
      _count: {
        select: {
          revisions: true,
          graphNodes: true,
          investigations: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const mapped = repositories.map((repo) => ({
    id: repo.id,
    workspaceId: repo.workspaceId,
    provider: repo.provider,
    externalId: repo.externalId,
    owner: repo.owner,
    name: repo.name,
    fullName: repo.fullName,
    defaultBranch: repo.defaultBranch,
    visibility: repo.visibility,
    aiExcluded: repo.aiExcluded,
    indexingStatus: repo.indexingStatus,
    currentRevisionId: repo.currentRevisionId,
    lastIndexedAt: repo.lastIndexedAt,
    revisionCount: repo._count.revisions,
    graphNodeCount: repo._count.graphNodes,
    investigationCount: repo._count.investigations,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  }));

  const { repositories: readable } = await filterReadableRepositoriesForUser(
    actorUserId,
    mapped,
    accessDeps,
  );
  const workspace = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultRepositoryId: true },
  });
  if (!workspace?.defaultRepositoryId) return readable;
  const preferredIndex = readable.findIndex(
    (repository) => repository.id === workspace.defaultRepositoryId,
  );
  if (preferredIndex <= 0) return readable;
  return [
    readable[preferredIndex]!,
    ...readable.slice(0, preferredIndex),
    ...readable.slice(preferredIndex + 1),
  ];
}

export async function createRepository(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: PrismaExecutor = prisma,
): Promise<RepositorySummary> {
  const input = createRepositorySchema.parse(rawInput);
  await requireWorkspaceMembership(db, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");

  const fullName = buildFullName(input.owner, input.name);

  try {
    const repo = await db.repository.create({
      data: {
        workspaceId,
        provider: input.provider,
        externalId: input.externalId ?? null,
        owner: input.owner,
        name: input.name,
        fullName,
        defaultBranch: input.defaultBranch,
        visibility: input.visibility,
      },
    });

    return {
      id: repo.id,
      workspaceId: repo.workspaceId,
      provider: repo.provider,
      externalId: repo.externalId,
      owner: repo.owner,
      name: repo.name,
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch,
      visibility: repo.visibility,
      aiExcluded: repo.aiExcluded,
      indexingStatus: repo.indexingStatus,
      currentRevisionId: repo.currentRevisionId,
      lastIndexedAt: repo.lastIndexedAt,
      revisionCount: 0,
      graphNodeCount: 0,
      investigationCount: 0,
      createdAt: repo.createdAt,
      updatedAt: repo.updatedAt,
    };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(
        "CONFLICT",
        409,
        "This repository is already registered in the workspace.",
      );
    }
    throw error;
  }
}

export async function getRepositoryForWorkspace(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  db: PrismaExecutor = prisma,
): Promise<RepositoryDetail> {
  await requireWorkspaceMembership(db, actorUserId, workspaceId);

  const repo = await db.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
    include: {
      currentRevision: {
        select: {
          id: true,
          commitSha: true,
          branch: true,
          indexingStatus: true,
          indexedAt: true,
        },
      },
      _count: {
        select: {
          revisions: true,
          graphNodes: true,
          graphEdges: true,
          investigations: true,
        },
      },
    },
  });

  if (!repo) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  return {
    id: repo.id,
    workspaceId: repo.workspaceId,
    provider: repo.provider,
    externalId: repo.externalId,
    owner: repo.owner,
    name: repo.name,
    fullName: repo.fullName,
    defaultBranch: repo.defaultBranch,
    visibility: repo.visibility,
    aiExcluded: repo.aiExcluded,
    indexingStatus: repo.indexingStatus,
    currentRevisionId: repo.currentRevisionId,
    lastIndexedAt: repo.lastIndexedAt,
    revisionCount: repo._count.revisions,
    graphNodeCount: repo._count.graphNodes,
    graphEdgeCount: repo._count.graphEdges,
    investigationCount: repo._count.investigations,
    currentRevision: repo.currentRevision,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  };
}

export async function updateRepository(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<RepositoryDetail> {
  const input = updateRepositorySchema.parse(rawInput);

  try {
    return await db.$transaction(async (tx) => {
      await requireWorkspaceMembership(tx, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");

      const existing = await tx.repository.findUnique({
        where: {
          id_workspaceId: {
            id: repositoryId,
            workspaceId,
          },
        },
      });

      if (!existing) {
        throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
      }

      const nextOwner = input.owner ?? existing.owner;
      const nextName = input.name ?? existing.name;
      const nextFullName = buildFullName(nextOwner, nextName);

      const updated = await tx.repository.update({
        where: {
          id_workspaceId: {
            id: repositoryId,
            workspaceId,
          },
        },
        data: {
          owner: nextOwner,
          name: nextName,
          fullName: nextFullName,
          ...(input.defaultBranch !== undefined
            ? { defaultBranch: input.defaultBranch }
            : {}),
          ...(input.visibility !== undefined
            ? { visibility: input.visibility }
            : {}),
        },
        include: {
          currentRevision: {
            select: {
              id: true,
              commitSha: true,
              branch: true,
              indexingStatus: true,
              indexedAt: true,
            },
          },
          _count: {
            select: {
              revisions: true,
              graphNodes: true,
              graphEdges: true,
              investigations: true,
            },
          },
        },
      });

      return {
        id: updated.id,
        workspaceId: updated.workspaceId,
        provider: updated.provider,
        externalId: updated.externalId,
        owner: updated.owner,
        name: updated.name,
        fullName: updated.fullName,
        defaultBranch: updated.defaultBranch,
        visibility: updated.visibility,
        aiExcluded: updated.aiExcluded,
        indexingStatus: updated.indexingStatus,
        currentRevisionId: updated.currentRevisionId,
        lastIndexedAt: updated.lastIndexedAt,
        revisionCount: updated._count.revisions,
        graphNodeCount: updated._count.graphNodes,
        graphEdgeCount: updated._count.graphEdges,
        investigationCount: updated._count.investigations,
        currentRevision: updated.currentRevision,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(
        "CONFLICT",
        409,
        "A repository with this name already exists in the workspace.",
      );
    }
    throw error;
  }
}

export async function deleteRepository(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  db: typeof prisma = prisma,
): Promise<{ deletedId: string }> {
  await db.$transaction(async (tx) => {
    await requireWorkspaceMembership(tx, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");

    const existing = await tx.repository.findUnique({
      where: {
        id_workspaceId: {
          id: repositoryId,
          workspaceId,
        },
      },
      select: { id: true },
    });

    if (!existing) {
      throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
    }

    await deleteRepositoriesWithDependencies(tx, [repositoryId]);
  });

  return { deletedId: repositoryId };
}
