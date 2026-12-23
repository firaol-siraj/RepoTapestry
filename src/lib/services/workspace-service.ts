import "server-only";
import {
  Prisma,
  type WorkspaceLandingPage,
  type WorkspaceRole,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { can, type SettingsAction, type SettingsRole } from "@/lib/settings/permissions";
import { updateWorkspaceSchema } from "@/lib/validation/workspace";

export type WorkspaceSummary = {
  id: string;
  name: string;
  slug: string;
  defaultLandingPage: WorkspaceLandingPage;
  aiInvestigationsEnabled: boolean;
  role: WorkspaceRole;
  memberCount: number;
  repositoryCount: number;
  createdAt: Date;
  updatedAt: Date;
};

export type WorkspaceMemberSummary = {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  createdAt: Date;
  updatedAt: Date;
  user: {
    id: string;
    name: string | null;
    email: string | null;
    avatarUrl: string | null;
  };
};

export type PrismaExecutor = typeof prisma | Prisma.TransactionClient;

/** Acquire the shared lock used to serialize workspace-scoped mutations. */
export async function lockWorkspaceForMutation(
  db: PrismaExecutor,
  workspaceId: string,
): Promise<void> {
  await db.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
}

export function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export async function requireWorkspaceMembership(
  db: PrismaExecutor,
  actorUserId: string,
  workspaceId: string,
  action?: SettingsAction,
) {
  const membership = await db.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId,
        userId: actorUserId,
      },
    },
  });

  if (!membership) {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "You do not have access to this workspace.",
    );
  }

  if (action && !can(membership.role as SettingsRole, action)) {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "You do not have permission to perform this action.",
    );
  }

  return membership;
}

export async function listWorkspacesForUser(
  actorUserId: string,
  db: PrismaExecutor = prisma,
): Promise<WorkspaceSummary[]> {
  const workspaces = await db.workspace.findMany({
    where: {
      members: {
        some: {
          userId: actorUserId,
        },
      },
    },
    include: {
      members: {
        where: {
          userId: actorUserId,
        },
        select: {
          role: true,
        },
      },
      _count: {
        select: {
          members: true,
          repositories: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    defaultLandingPage: workspace.defaultLandingPage ?? "OVERVIEW",
    aiInvestigationsEnabled: workspace.aiInvestigationsEnabled,
    role: workspace.members[0]?.role ?? "MEMBER",
    memberCount: workspace._count.members,
    repositoryCount: workspace._count.repositories,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }));
}

export async function getWorkspaceForUser(
  actorUserId: string,
  workspaceId: string,
  db: PrismaExecutor = prisma,
): Promise<WorkspaceSummary> {
  const membership = await requireWorkspaceMembership(db, actorUserId, workspaceId, "VIEW_SETTINGS");

  const workspace = await db.workspace.findUnique({
    where: { id: workspaceId },
    include: {
      _count: {
        select: {
          members: true,
          repositories: true,
        },
      },
    },
  });

  if (!workspace) {
    throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  }

  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    defaultLandingPage: workspace.defaultLandingPage ?? "OVERVIEW",
    aiInvestigationsEnabled: workspace.aiInvestigationsEnabled,
    role: membership.role,
    memberCount: workspace._count.members,
    repositoryCount: workspace._count.repositories,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  };
}

export async function updateWorkspace(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: PrismaExecutor = prisma,
): Promise<WorkspaceSummary> {
  const input = updateWorkspaceSchema.parse(rawInput);

  try {
    return await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, workspaceId);
      const membership = await requireWorkspaceMembership(tx, actorUserId, workspaceId, "EDIT_SETTINGS");
      const updated = await tx.workspace.update({
        where: { id: workspaceId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
        },
        include: { _count: { select: { members: true, repositories: true } } },
      });
      return {
        id: updated.id, name: updated.name, slug: updated.slug,
        defaultLandingPage: updated.defaultLandingPage ?? "OVERVIEW",
        aiInvestigationsEnabled: updated.aiInvestigationsEnabled,
        role: membership.role, memberCount: updated._count.members,
        repositoryCount: updated._count.repositories,
        createdAt: updated.createdAt, updatedAt: updated.updatedAt,
      };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(
        "CONFLICT",
        409,
        "A workspace with this slug already exists.",
      );
    }
    throw error;
  }
}

export async function deleteRepositoriesWithDependencies(
  tx: Prisma.TransactionClient,
  repositoryIds: readonly string[],
): Promise<void> {
  if (repositoryIds.length === 0) {
    return;
  }

  const ids = [...repositoryIds];

  await tx.workspace.updateMany({
    where: { defaultRepositoryId: { in: ids } },
    data: { defaultRepositoryId: null },
  });

  await tx.investigation.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await (
    tx as unknown as {
      repositoryFile?: {
        deleteMany(args: { where: { repositoryId: { in: string[] } } }): Promise<unknown>;
      };
    }
  ).repositoryFile?.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await tx.repository.updateMany({
    where: { id: { in: ids } },
    data: { currentRevisionId: null },
  });

  await tx.graphSnapshot.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await tx.graphChange.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await tx.graphEdge.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await tx.graphNode.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await tx.repositoryRevision.deleteMany({
    where: { repositoryId: { in: ids } },
  });

  await tx.repository.deleteMany({
    where: { id: { in: ids } },
  });
}

export async function deleteWorkspace(
  actorUserId: string,
  workspaceId: string,
  db: typeof prisma = prisma,
): Promise<{ deletedId: string }> {
  await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireWorkspaceMembership(tx, actorUserId, workspaceId, "DELETE_WORKSPACE");
    const repositories = await tx.repository.findMany({
      where: { workspaceId },
      select: { id: true },
    });
    const repositoryIds = repositories.map((repo) => repo.id);

    await tx.investigation.deleteMany({
      where: { workspaceId },
    });

    await deleteRepositoriesWithDependencies(tx, repositoryIds);

    await tx.workspace.delete({
      where: { id: workspaceId },
    });
  });

  return { deletedId: workspaceId };
}

export async function listWorkspaceMembers(
  actorUserId: string,
  workspaceId: string,
  db: PrismaExecutor = prisma,
): Promise<WorkspaceMemberSummary[]> {
  const membership = await requireWorkspaceMembership(db, actorUserId, workspaceId, "VIEW_SETTINGS");

  const members = await db.workspaceMember.findMany({
    where: { workspaceId },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
        },
      },
    },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
  });

  return membership.role === "MEMBER"
    ? members.map((member) => ({ ...member, user: { ...member.user, email: null } }))
    : members;
}
