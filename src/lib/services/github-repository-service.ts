import "server-only";
import { prisma } from "@/lib/prisma";
import {
  defaultGitHubClient,
  type GitHubClient,
  type GitHubRepositoryPage,
  type NormalizedGitHubRepository,
} from "@/lib/integrations/github-client";
import { ServiceError } from "@/lib/services/errors";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import type {
  RepositoryDetail,
  RepositorySummary,
} from "@/lib/services/repository-service";
import {
  isUniqueConstraintError,
  lockWorkspaceForMutation,
  requireWorkspaceMembership,
  type PrismaExecutor,
} from "@/lib/services/workspace-service";
import {
  importGitHubRepositorySchema,
  listGitHubRepositoriesQuerySchema,
} from "@/lib/validation/github";

export interface GitHubRepositoryServiceDeps {
  readonly db?: PrismaExecutor;
  readonly getAccessToken?: (userId: string) => Promise<string>;
  readonly githubClient?: GitHubClient;
}

export interface DiscoverGitHubRepositoriesResult {
  readonly repositories: GitHubRepositoryPage["repositories"];
  readonly pagination: {
    readonly page: number;
    readonly perPage: number;
    readonly hasNextPage: boolean;
    readonly nextPage: number | null;
  };
}

function buildFullName(owner: string, name: string): string {
  return `${owner}/${name}`.toLowerCase();
}

export async function discoverGitHubRepositories(
  actorUserId: string,
  rawQuery: unknown,
  deps: Omit<GitHubRepositoryServiceDeps, "db"> = {},
): Promise<DiscoverGitHubRepositoriesResult> {
  const query = listGitHubRepositoriesQuerySchema.parse(rawQuery);
  const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
  const githubClient = deps.githubClient ?? defaultGitHubClient;

  const accessToken = await getAccessToken(actorUserId);
  const pageResult = await githubClient.listAccessibleRepositories(
    accessToken,
    {
      page: query.page,
      perPage: query.perPage,
    },
  );

  return {
    repositories: pageResult.repositories,
    pagination: {
      page: pageResult.page,
      perPage: pageResult.perPage,
      hasNextPage: pageResult.hasNextPage,
      nextPage: pageResult.nextPage,
    },
  };
}

export async function importGitHubRepositoryToWorkspace(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  deps: GitHubRepositoryServiceDeps = {},
): Promise<RepositorySummary> {
  const input = importGitHubRepositorySchema.parse(rawInput);
  const db = deps.db ?? prisma;
  const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
  const githubClient = deps.githubClient ?? defaultGitHubClient;

  await requireWorkspaceMembership(db, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");

  const accessToken = await getAccessToken(actorUserId);
  const remoteRepo = await githubClient.getRepositoryByFullName(
    accessToken,
    input.owner,
    input.name,
  );

  try {
    const repo = await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, workspaceId);
      await requireWorkspaceMembership(tx, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");
      return tx.repository.create({
        data: {
          workspaceId,
          syncUserId: actorUserId,
          provider: "GITHUB",
          externalId: remoteRepo.externalId,
          owner: remoteRepo.owner,
          name: remoteRepo.name,
          fullName: buildFullName(remoteRepo.owner, remoteRepo.name),
          defaultBranch: remoteRepo.defaultBranch,
          visibility: remoteRepo.visibility,
        },
      });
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
        "This GitHub repository is already imported into the workspace.",
      );
    }
    throw error;
  }
}

export async function syncWorkspaceGitHubRepository(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  deps: GitHubRepositoryServiceDeps = {},
): Promise<RepositoryDetail> {
  const db = deps.db ?? prisma;
  const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
  const githubClient = deps.githubClient ?? defaultGitHubClient;

  await requireWorkspaceMembership(db, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");

  const existing = await db.repository.findUnique({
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

  if (existing.provider !== "GITHUB") {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "Only GitHub repositories can be synchronized with GitHub.",
    );
  }

  const accessToken = await getAccessToken(actorUserId);
  let remoteRepo: NormalizedGitHubRepository;

  if (existing.externalId && /^\d+$/.test(existing.externalId)) {
    remoteRepo = await githubClient.getRepositoryById(
      accessToken,
      existing.externalId,
    );
  } else {
    remoteRepo = await githubClient.getRepositoryByFullName(
      accessToken,
      existing.owner,
      existing.name,
    );
  }

  try {
    const updated = await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, workspaceId);
      await requireWorkspaceMembership(tx, actorUserId, workspaceId, "MANAGE_GITHUB_REPOSITORIES");
      const current = await tx.repository.findUnique({
        where: { id_workspaceId: { id: repositoryId, workspaceId } },
        select: { provider: true },
      });
      if (!current) throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
      if (current.provider !== "GITHUB") throw new ServiceError("BAD_REQUEST", 400, "Only GitHub repositories can be synchronized with GitHub.");
      return tx.repository.update({
        where: {
          id_workspaceId: {
            id: repositoryId,
            workspaceId,
          },
        },
        data: {
          externalId: remoteRepo.externalId,
          owner: remoteRepo.owner,
          name: remoteRepo.name,
          fullName: buildFullName(remoteRepo.owner, remoteRepo.name),
          defaultBranch: remoteRepo.defaultBranch,
          visibility: remoteRepo.visibility,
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
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(
        "CONFLICT",
        409,
        "Another repository with this GitHub identity already exists in the workspace.",
      );
    }
    throw error;
  }
}
