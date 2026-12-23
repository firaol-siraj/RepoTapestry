import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma, type WorkspaceRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  createDefaultSnapshotStore,
  type SnapshotStore,
} from "@/lib/indexing/snapshot-store";
import {
  listRepositoriesForWorkspace,
} from "@/lib/services/repository-service";
import type { RepositoryAccessDeps } from "@/lib/services/repository-access-service";
import { ServiceError } from "@/lib/services/errors";
import { can, type SettingsAction, type SettingsRole } from "@/lib/settings/permissions";
import {
  deleteRepositoriesWithDependencies,
  lockWorkspaceForMutation,
  type PrismaExecutor,
} from "@/lib/services/workspace-service";
import {
  deleteWorkspaceConfirmationSchema,
  settingsWorkspaceSlugSchema,
  updateWorkspaceGeneralSchema,
  updateWorkspacePreferencesSchema,
} from "@/lib/validation/workspace-settings";

export type WorkspaceGeneralSettings = {
  workspace: {
    id: string;
    name: string;
    slug: string;
    description: string;
    iconUrl: null;
    role: WorkspaceRole;
    createdAt: string;
    updatedAt: string;
    owner: { name: string; handle: string };
  };
  preferences: {
    defaultLandingPage:
      | "OVERVIEW"
      | "REPOSITORIES"
      | "CODE_SEARCH"
      | "ARCHITECTURE"
      | "EVOLUTION"
      | "INVESTIGATIONS";
    defaultRepositoryId: string | null;
  };
  permissions: { canEdit: boolean; canDelete: boolean };
  repositories: { id: string; fullName: string }[];
};

export async function requireSettingsWorkspaceMembership(
  actorUserId: string,
  workspaceId: string,
  db: PrismaExecutor = prisma,
  action?: SettingsAction,
  permissionMessage = "Only workspace owners and admins can change these settings.",
) {
  const membership = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorUserId } },
  });
  if (!membership) {
    // Hide workspace existence from users who are not members.
    throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  }
  if (action && !can(membership.role as SettingsRole, action)) {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      permissionMessage,
    );
  }
  return membership;
}

export async function getWorkspaceGeneralSettings(
  actorUserId: string,
  workspaceId: string,
  db: PrismaExecutor = prisma,
  accessDeps?: RepositoryAccessDeps,
): Promise<WorkspaceGeneralSettings> {
  const membership = await requireSettingsWorkspaceMembership(
    actorUserId,
    workspaceId,
    db,
    "VIEW_SETTINGS",
  );
  const workspace = await db.workspace.findUnique({
    where: { id: workspaceId },
    include: {
      members: {
        where: { role: "OWNER" },
        take: 1,
        include: { user: { select: { name: true, email: true } } },
      },
    },
  });
  if (!workspace) {
    throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  }

  const owner = workspace.members[0]?.user;
  if (!owner) {
    throw new ServiceError(
      "SERVICE_UNAVAILABLE",
      503,
      "Workspace ownership information is unavailable.",
    );
  }

  const repositories = await listRepositoriesForWorkspace(
    actorUserId,
    workspaceId,
    db,
    accessDeps,
  );
  const effectiveDefaultRepositoryId = repositories.some(
    (repository) => repository.id === workspace.defaultRepositoryId,
  )
    ? workspace.defaultRepositoryId
    : repositories[0]?.id ?? null;

  return {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      description: workspace.description,
      iconUrl: null,
      role: membership.role,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
      owner: {
        name: owner.name?.trim() || owner.email.split("@")[0] || "Workspace owner",
        handle: owner.email.split("@")[0] || "owner",
      },
    },
    preferences: {
      defaultLandingPage: workspace.defaultLandingPage,
      defaultRepositoryId: effectiveDefaultRepositoryId,
    },
    permissions: {
      canEdit: can(membership.role, "EDIT_SETTINGS"),
      canDelete: can(membership.role, "DELETE_WORKSPACE"),
    },
    repositories: repositories.map(({ id, fullName }) => ({ id, fullName })),
  };
}

function parseVersion(version: string): Date {
  const date = new Date(version);
  if (Number.isNaN(date.getTime())) {
    throw new ServiceError("BAD_REQUEST", 400, "Workspace version is invalid.");
  }
  return date;
}

export async function updateWorkspaceGeneralSettings(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
) {
  const input = updateWorkspaceGeneralSchema.parse(rawInput);
  const expectedVersion = parseVersion(input.version);

  try {
    await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, workspaceId);
      await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "EDIT_SETTINGS");
      const result = await tx.workspace.updateMany({
        where: { id: workspaceId, updatedAt: expectedVersion },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
        },
      });
      if (result.count === 0) {
        throw new ServiceError(
          "CONFLICT",
          409,
          "Workspace settings changed since you opened this page. Refresh and try again.",
        );
      }
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new ServiceError("CONFLICT", 409, "That workspace slug is already in use.", "slug");
    }
    throw error;
  }

  return getWorkspaceGeneralSettings(actorUserId, workspaceId, db);
}

export async function updateWorkspacePreferences(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
  accessDeps?: RepositoryAccessDeps,
) {
  const input = updateWorkspacePreferencesSchema.parse(rawInput);
  const expectedVersion = parseVersion(input.version);

  if (input.defaultRepositoryId) {
    const readableRepositories = await listRepositoriesForWorkspace(
      actorUserId,
      workspaceId,
      db,
      accessDeps,
    );
    if (!readableRepositories.some((repo) => repo.id === input.defaultRepositoryId)) {
      throw new ServiceError(
        "BAD_REQUEST",
        400,
        "Choose a repository you can access with your GitHub account.",
      );
    }
  }

  await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "EDIT_SETTINGS");
    const result = await tx.workspace.updateMany({
      where: { id: workspaceId, updatedAt: expectedVersion },
      data: {
        ...(input.defaultLandingPage !== undefined
          ? { defaultLandingPage: input.defaultLandingPage }
          : {}),
        ...(input.defaultRepositoryId !== undefined
          ? { defaultRepositoryId: input.defaultRepositoryId }
          : {}),
      },
    });
    if (result.count === 0) {
      throw new ServiceError(
        "CONFLICT",
        409,
        "Workspace settings changed since you opened this page. Refresh and try again.",
      );
    }
  });

  return getWorkspaceGeneralSettings(actorUserId, workspaceId, db, accessDeps);
}

export async function checkWorkspaceSlugAvailability(
  actorUserId: string,
  workspaceId: string,
  rawSlug: string,
  db: PrismaExecutor = prisma,
) {
  await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "EDIT_SETTINGS");
  const slug = settingsWorkspaceSlugSchema.parse(rawSlug);
  const conflict = await db.workspace.findFirst({
    where: {
      slug: { equals: slug, mode: "insensitive" },
      id: { not: workspaceId },
    },
    select: { id: true },
  });
  return { slug, available: conflict === null };
}

export interface ProcessSnapshotCleanupOptions {
  readonly db?: typeof prisma;
  readonly snapshotStore?: SnapshotStore;
  readonly taskId?: string;
  readonly now?: Date;
  readonly limit?: number;
}

export async function processWorkspaceSnapshotCleanupTasks(
  options: ProcessSnapshotCleanupOptions = {},
): Promise<{ processed: number; completed: number; pending: number }> {
  const db = options.db ?? prisma;
  const snapshotStore = options.snapshotStore ?? createDefaultSnapshotStore();
  const now = options.now ?? new Date();
  const tasks = await db.workspaceSnapshotCleanupTask.findMany({
    where: {
      completedAt: null,
      nextAttemptAt: { lte: now },
      ...(options.taskId ? { id: options.taskId } : {}),
    },
    orderBy: { nextAttemptAt: "asc" },
    take: options.limit ?? 10,
  });

  let completed = 0;
  let pending = 0;
  for (const task of tasks) {
    const remainingKeys: string[] = [];
    for (const key of task.storageKeys) {
      try {
        await snapshotStore.deleteSnapshot(key);
      } catch {
        remainingKeys.push(key);
      }
    }

    const attemptCount = task.attemptCount + 1;
    if (remainingKeys.length === 0) {
      completed++;
      await db.workspaceSnapshotCleanupTask.update({
        where: { id: task.id },
        data: {
          storageKeys: [],
          attemptCount,
          lastError: null,
          completedAt: now,
        },
      });
    } else {
      pending++;
      const retryDelayMs = Math.min(
        24 * 60 * 60 * 1000,
        15_000 * 2 ** Math.min(attemptCount - 1, 12),
      );
      await db.workspaceSnapshotCleanupTask.update({
        where: { id: task.id },
        data: {
          storageKeys: remainingKeys,
          attemptCount,
          nextAttemptAt: new Date(now.getTime() + retryDelayMs),
          lastError: "Snapshot cleanup will retry.",
        },
      });
    }
  }

  return { processed: tasks.length, completed, pending };
}

export async function deleteWorkspaceWithConfirmation(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
  snapshotStore?: SnapshotStore,
): Promise<{ deletedId: string; cleanupPending: boolean }> {
  const input = deleteWorkspaceConfirmationSchema.parse(rawInput);
  await requireSettingsWorkspaceMembership(
    actorUserId,
    workspaceId,
    db,
    "DELETE_WORKSPACE",
    "Only workspace owners can delete this workspace.",
  );

  const cleanupTaskId = await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(
      actorUserId,
      workspaceId,
      tx,
      "DELETE_WORKSPACE",
      "Only workspace owners can delete this workspace.",
    );
    const workspace = await tx.workspace.findUnique({
      where: { id: workspaceId },
      select: { name: true },
    });
    if (!workspace) {
      throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
    }
    if (workspace.name !== input.name) {
      throw new ServiceError(
        "BAD_REQUEST",
        400,
        "The workspace name does not match.",
      );
    }

    const repositories = await tx.repository.findMany({
      where: { workspaceId },
      select: { id: true },
    });
    const repositoryIds = repositories.map((repo) => repo.id);
    const snapshots = repositoryIds.length
      ? await tx.graphSnapshot.findMany({
          where: { repositoryId: { in: repositoryIds } },
          select: { storageKey: true },
        })
      : [];
    const storageKeys = snapshots.map((snapshot) => snapshot.storageKey);
    let taskId: string | null = null;
    if (storageKeys.length) {
      const task = await tx.workspaceSnapshotCleanupTask.create({
        data: { id: randomUUID(), storageKeys },
        select: { id: true },
      });
      taskId = task.id;
    }

    if (repositoryIds.length) {
      await tx.workspace.updateMany({
        where: {
          id: workspaceId,
          defaultRepositoryId: { in: repositoryIds },
        },
        data: { defaultRepositoryId: null },
      });
    }
    await tx.investigation.deleteMany({ where: { workspaceId } });
    await deleteRepositoriesWithDependencies(tx, repositoryIds);
    await tx.workspace.delete({ where: { id: workspaceId } });
    return taskId;
  });

  if (cleanupTaskId) {
    await processWorkspaceSnapshotCleanupTasks({
      db,
      snapshotStore,
      taskId: cleanupTaskId,
    });
  }
  const cleanupPending = cleanupTaskId
    ? (await db.workspaceSnapshotCleanupTask.findUnique({
        where: { id: cleanupTaskId },
        select: { completedAt: true },
      }))?.completedAt === null
    : false;

  return { deletedId: workspaceId, cleanupPending };
}
