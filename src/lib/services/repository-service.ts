import "server-only";
import type {
  IndexingStatus,
  RepositoryProvider,
  RepositoryVisibility,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  serializeRepositoryIndexJob,
  type SerializedRepositoryIndexJob,
} from "@/lib/services/indexing-job-service";
import { ServiceError } from "@/lib/services/errors";
import {
  canUserReadRepository,
  filterReadableRepositoriesForUser,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import {
  deleteRepositoriesWithDependencies,
  lockWorkspaceForMutation,
  requireWorkspaceMembership,
  type PrismaExecutor,
} from "@/lib/services/workspace-service";
import { updateRepositorySchema } from "@/lib/validation/workspace";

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
  indexingError: string | null;
  indexTruncated: boolean;
  currentRevisionId: string | null;
  contentCommitSha?: string | null;
  lastIndexedAt: Date | null;
  revisionCount: number;
  graphNodeCount: number;
  investigationCount: number;
  createdAt: Date;
  updatedAt: Date;
};

export type RepositoryDetail = RepositorySummary & {
  graphEdgeCount: number;
  indexTruncationReason?: "max_files_reached" | "max_total_bytes_reached" | null;
  latestJob?: SerializedRepositoryIndexJob | null;
  currentRevision: {
    id: string;
    commitSha: string;
    branch: string | null;
    indexingStatus: IndexingStatus;
    indexedAt: Date | null;
  } | null;
};

export function isSnapshotTruncated(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  return "truncated" in metadata && metadata.truncated === true;
}

export function getSnapshotTruncationReason(
  metadata: unknown,
): "max_files_reached" | "max_total_bytes_reached" | null {
  if (!metadata || typeof metadata !== "object" || !("truncationReason" in metadata)) {
    return null;
  }
  const reason = metadata.truncationReason;
  return reason === "max_files_reached" || reason === "max_total_bytes_reached"
    ? reason
    : null;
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
      currentRevision: {
        select: {
          graphSnapshots: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { metadata: true },
          },
        },
      },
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
    indexingError: repo.indexingError ?? null,
    indexTruncated: isSnapshotTruncated(repo.currentRevision?.graphSnapshots?.[0]?.metadata),
    indexTruncationReason: getSnapshotTruncationReason(repo.currentRevision?.graphSnapshots?.[0]?.metadata),
    currentRevisionId: repo.currentRevisionId,
    contentCommitSha: repo.contentCommitSha,
    lastIndexedAt: repo.lastIndexedAt,
    revisionCount: repo._count.revisions,
    graphNodeCount: repo._count.graphNodes,
    investigationCount: repo._count.investigations,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  }));

  const { repositories: readable, githubUnavailable } = await filterReadableRepositoriesForUser(
    actorUserId,
    mapped,
    accessDeps,
  );
  if (githubUnavailable) {
    throw new ServiceError("BAD_GATEWAY", 502, "GitHub is unavailable. Please try again later.");
  }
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

export async function getRepositoryForWorkspace(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  db: PrismaExecutor = prisma,
  accessDeps?: RepositoryAccessDeps,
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
          graphSnapshots: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { metadata: true },
          },
        },
      },
      indexingJobs: {
        orderBy: { createdAt: "desc" },
        take: 1,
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

  // Workspace membership alone does not grant access to a repository that the
  // member's own GitHub account cannot read. The shared check uses the same
  // short-lived per-user decision cache as repository listing and fails closed
  // when the token is missing, revoked, or GitHub cannot verify access.
  const access = await canUserReadRepository(actorUserId, repo, accessDeps);
  if (!access.allowed) {
    if (access.unavailable) {
      throw new ServiceError("BAD_GATEWAY", 502, "GitHub is unavailable. Please try again later.");
    }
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
    indexingError: repo.indexingError ?? null,
    indexTruncated: isSnapshotTruncated(repo.currentRevision?.graphSnapshots?.[0]?.metadata),
    indexTruncationReason: getSnapshotTruncationReason(repo.currentRevision?.graphSnapshots?.[0]?.metadata),
    currentRevisionId: repo.currentRevisionId,
    lastIndexedAt: repo.lastIndexedAt,
    revisionCount: repo._count.revisions,
    graphNodeCount: repo._count.graphNodes,
    graphEdgeCount: repo._count.graphEdges,
    investigationCount: repo._count.investigations,
    latestJob: Array.isArray((repo as { indexingJobs?: unknown[] }).indexingJobs) &&
      (repo as { indexingJobs: Parameters<typeof serializeRepositoryIndexJob>[0][] }).indexingJobs[0]
      ? serializeRepositoryIndexJob(
          (repo as { indexingJobs: Parameters<typeof serializeRepositoryIndexJob>[0][] }).indexingJobs[0]!,
        )
      : null,
    currentRevision: repo.currentRevision
      ? {
          id: repo.currentRevision.id,
          commitSha: repo.currentRevision.commitSha,
          branch: repo.currentRevision.branch,
          indexingStatus: repo.currentRevision.indexingStatus,
          indexedAt: repo.currentRevision.indexedAt,
        }
      : null,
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

  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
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

    const updated = await tx.repository.update({
      where: {
        id_workspaceId: {
          id: repositoryId,
          workspaceId,
        },
      },
      data: {
        ...(input.aiExcluded !== undefined ? { aiExcluded: input.aiExcluded } : {}),
        ...(input.trackedBranchOverride !== undefined
          ? { trackedBranchOverride: input.trackedBranchOverride }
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
            graphSnapshots: {
              orderBy: { createdAt: "desc" },
              take: 1,
              select: { metadata: true },
            },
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
      indexingError: updated.indexingError ?? null,
      indexTruncated: isSnapshotTruncated(updated.currentRevision?.graphSnapshots?.[0]?.metadata),
      currentRevisionId: updated.currentRevisionId,
      lastIndexedAt: updated.lastIndexedAt,
      revisionCount: updated._count.revisions,
      graphNodeCount: updated._count.graphNodes,
      graphEdgeCount: updated._count.graphEdges,
      investigationCount: updated._count.investigations,
      currentRevision: updated.currentRevision
        ? {
            id: updated.currentRevision.id,
            commitSha: updated.currentRevision.commitSha,
            branch: updated.currentRevision.branch,
            indexingStatus: updated.currentRevision.indexingStatus,
            indexedAt: updated.currentRevision.indexedAt,
          }
        : null,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  });
}

/**
 * Read-only audit query: lists repositories missing a `syncUserId` or whose
 * GitHub `externalId` is missing or non-numeric and needs re-verification.
 */
export async function listRepositoriesNeedingIdentityVerification(
  workspaceId?: string,
  db: PrismaExecutor = prisma,
) {
  const rows = await db.repository.findMany({
    where: workspaceId ? { workspaceId } : undefined,
    select: {
      id: true,
      workspaceId: true,
      provider: true,
      externalId: true,
      fullName: true,
      syncUserId: true,
    },
    orderBy: { createdAt: "asc" },
  });

  return rows.filter(
    (repo) =>
      repo.syncUserId === null ||
      repo.externalId === null ||
      (repo.provider === "GITHUB" && !/^\d+$/.test(repo.externalId)),
  );
}

/**
 * Read-only audit query: lists existing non-public repositories without deleting them.
 */
export async function listNonPublicRepositories(
  workspaceId?: string,
  db: PrismaExecutor = prisma,
) {
  return db.repository.findMany({
    where: {
      ...(workspaceId ? { workspaceId } : {}),
      visibility: { not: "PUBLIC" },
    },
    select: {
      id: true,
      workspaceId: true,
      externalId: true,
      fullName: true,
      visibility: true,
    },
    orderBy: { createdAt: "asc" },
  });
}

export async function deleteRepository(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  db: typeof prisma = prisma,
): Promise<{ deletedId: string }> {
  await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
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
