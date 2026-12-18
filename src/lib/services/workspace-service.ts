import "server-only";
import { randomUUID } from "node:crypto";
import {
  Prisma,
  type WorkspaceLandingPage,
  type WorkspaceRole,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { can, type SettingsAction, type SettingsRole } from "@/lib/settings/permissions";
import {
  addMemberSchema,
  createWorkspaceSchema,
  slugifyWorkspaceName,
  transferOwnershipSchema,
  updateMemberRoleSchema,
  updateWorkspaceSchema,
} from "@/lib/validation/workspace";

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

export async function createWorkspace(
  actorUserId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<WorkspaceSummary> {
  const input = createWorkspaceSchema.parse(rawInput);
  const slug = input.slug ?? slugifyWorkspaceName(input.name);

  try {
    return await db.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          id: randomUUID(),
          name: input.name,
          slug,
        },
      });

      await tx.workspaceMember.create({
        data: {
          id: randomUUID(),
          workspaceId: workspace.id,
          userId: actorUserId,
          role: "OWNER",
        },
      });

      return {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        defaultLandingPage: workspace.defaultLandingPage ?? "OVERVIEW",
        aiInvestigationsEnabled: workspace.aiInvestigationsEnabled,
        role: "OWNER",
        memberCount: 1,
        repositoryCount: 0,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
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
  const membership = await requireWorkspaceMembership(db, actorUserId, workspaceId, "EDIT_SETTINGS");

  try {
    const updated = await db.workspace.update({
      where: { id: workspaceId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
      },
      include: {
        _count: {
          select: {
            members: true,
            repositories: true,
          },
        },
      },
    });

    return {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      defaultLandingPage: updated.defaultLandingPage ?? "OVERVIEW",
      aiInvestigationsEnabled: updated.aiInvestigationsEnabled,
      role: membership.role,
      memberCount: updated._count.members,
      repositoryCount: updated._count.repositories,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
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
  await requireWorkspaceMembership(db, actorUserId, workspaceId, "DELETE_WORKSPACE");

  await db.$transaction(async (tx) => {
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

export async function addWorkspaceMember(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: PrismaExecutor = prisma,
): Promise<WorkspaceMemberSummary> {
  const input = addMemberSchema.parse(rawInput);
  const actorMembership = await requireWorkspaceMembership(db, actorUserId, workspaceId, "MANAGE_INVITATIONS");

  if (actorMembership.role === "ADMIN" && input.role !== "MEMBER") {
    throw new ServiceError("FORBIDDEN", 403, "Admins can invite members only.");
  }

  if (input.role === "OWNER" && actorMembership.role !== "OWNER") {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Only a workspace owner can assign the OWNER role.",
    );
  }

  const targetUser = await db.user.findUnique({
    where: { email: input.email },
    select: {
      id: true,
      name: true,
      email: true,
      avatarUrl: true,
    },
  });

  if (!targetUser) {
    throw new ServiceError(
      "NOT_FOUND",
      404,
      "No registered user found with that email address.",
    );
  }

  const existing = await db.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId,
        userId: targetUser.id,
      },
    },
  });

  if (existing) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "This user is already a member of the workspace.",
    );
  }

  return db.workspaceMember.create({
    data: {
      id: randomUUID(),
      workspaceId,
      userId: targetUser.id,
      role: input.role,
    },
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
  });
}

export async function updateWorkspaceMemberRole(
  actorUserId: string,
  workspaceId: string,
  memberId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<WorkspaceMemberSummary> {
  const input = updateMemberRoleSchema.parse(rawInput);

  return db.$transaction(async (tx) => {
    const actorMembership = await requireWorkspaceMembership(tx, actorUserId, workspaceId, "MANAGE_MEMBER_ROLES");

    const target = await tx.workspaceMember.findUnique({
      where: { id: memberId },
    });

    if (!target || target.workspaceId !== workspaceId) {
      throw new ServiceError("NOT_FOUND", 404, "Workspace member not found.");
    }

    if (actorMembership.role === "ADMIN" && target.role !== "MEMBER") {
      throw new ServiceError( "FORBIDDEN", 403, "Admins can change roles for members only.");
    }

    if (
      (target.role === "OWNER" || input.role === "OWNER") &&
      actorMembership.role !== "OWNER"
    ) {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "Only a workspace owner can grant or revoke the OWNER role.",
      );
    }

    if (target.role === "OWNER" && input.role !== "OWNER") {
      const ownerCount = await tx.workspaceMember.count({
        where: {
          workspaceId,
          role: "OWNER",
        },
      });

      if (ownerCount <= 1) {
        throw new ServiceError(
          "CONFLICT",
          409,
          "Cannot demote the last workspace owner. Transfer ownership to another member first.",
        );
      }
    }

    if (target.userId === actorUserId) {
      throw new ServiceError("FORBIDDEN", 403, "You cannot change your own workspace role.");
    }

    return tx.workspaceMember.update({
      where: { id: memberId },
      data: { role: input.role },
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
    });
  });
}

export async function transferWorkspaceOwnership(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<{ previousOwnerId: string; newOwnerId: string }> {
  const input = transferOwnershipSchema.parse(rawInput);

  return db.$transaction(async (tx) => {
    const actorMembership = await requireWorkspaceMembership(tx, actorUserId, workspaceId, "TRANSFER_OWNERSHIP");

    const targetMember = await tx.workspaceMember.findUnique({
      where: { id: input.targetMemberId },
    });

    if (!targetMember || targetMember.workspaceId !== workspaceId) {
      throw new ServiceError("NOT_FOUND", 404, "Target member not found.");
    }

    if (targetMember.id === actorMembership.id) {
      throw new ServiceError(
        "BAD_REQUEST",
        400,
        "You already own this workspace. Select another member to transfer ownership.",
      );
    }

    await tx.workspaceMember.update({
      where: { id: targetMember.id },
      data: { role: "OWNER" },
    });

    await tx.workspaceMember.update({
      where: { id: actorMembership.id },
      data: { role: input.demoteCurrentOwnerTo },
    });

    return {
      previousOwnerId: actorMembership.id,
      newOwnerId: targetMember.id,
    };
  });
}

export async function removeWorkspaceMember(
  actorUserId: string,
  workspaceId: string,
  memberId: string,
  db: typeof prisma = prisma,
): Promise<{ removedMemberId: string }> {
  return db.$transaction(async (tx) => {
    const actorMembership = await requireWorkspaceMembership(tx, actorUserId, workspaceId, "REMOVE_MEMBERS");

    const target = await tx.workspaceMember.findUnique({
      where: { id: memberId },
    });

    if (!target || target.workspaceId !== workspaceId) {
      throw new ServiceError("NOT_FOUND", 404, "Workspace member not found.");
    }

    if (actorMembership.role === "ADMIN" && target.role !== "MEMBER") {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "Admins can remove members only.",
      );
    }

    if (target.role === "OWNER") {
      const ownerCount = await tx.workspaceMember.count({
        where: {
          workspaceId,
          role: "OWNER",
        },
      });

      if (ownerCount <= 1) {
        throw new ServiceError(
          "CONFLICT",
          409,
          "Cannot remove the last workspace owner. Transfer ownership or delete the workspace instead.",
        );
      }
    }

    if (target.userId === actorUserId) {
      throw new ServiceError("FORBIDDEN", 403, "You cannot remove yourself from this workspace.");
    }

    await tx.workspaceMember.delete({
      where: { id: memberId },
    });

    return { removedMemberId: memberId };
  });
}
