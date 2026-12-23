import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { deleteRepositoriesWithDependencies } from "@/lib/services/workspace-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import { lockWorkspaceForMutation } from "@/lib/services/workspace-service";
import { settingsWorkspaceSlugSchema } from "@/lib/validation/workspace-settings";
import { getAuthenticatedGitHubUser } from "@/lib/integrations/github-client";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";

const DISCONNECT_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export interface ScheduleWorkspaceGitHubDisconnectOptions {
  readonly db?: typeof prisma;
  readonly now?: Date;
}

/** Schedules only workspace GitHub repository data for removal after seven days. */
export async function scheduleWorkspaceGitHubDisconnect(
  actorUserId: string,
  workspaceId: string,
  rawSlug: unknown,
  options: ScheduleWorkspaceGitHubDisconnectOptions = {},
): Promise<{ deleteAfter: string; repositoryCount: number }> {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "DISCONNECT_WORKSPACE_GITHUB", "Only workspace owners can disconnect GitHub for this workspace.");
  if (typeof rawSlug !== "string") throw new ServiceError("BAD_REQUEST", 400, "Type the workspace slug to confirm.", "slug");
  const slug = settingsWorkspaceSlugSchema.parse(rawSlug);
  if (rawSlug !== slug) throw new ServiceError("BAD_REQUEST", 400, "Type the workspace slug exactly as shown.", "slug");

  try {
    return await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, workspaceId);
      await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "DISCONNECT_WORKSPACE_GITHUB", "Only workspace owners can disconnect GitHub for this workspace.");
      const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
      if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
      if (workspace.slug !== slug) throw new ServiceError("BAD_REQUEST", 400, "The workspace slug does not match.", "slug");
      const active = await tx.workspaceGitHubDisconnect.findFirst({
        where: { workspaceId, canceledAt: null, completedAt: null },
        select: { deleteAfter: true },
      });
      if (active) throw new ServiceError("CONFLICT", 409, "A GitHub disconnect is already scheduled for this workspace.");
      const repositoryCount = await tx.repository.count({ where: { workspaceId, provider: "GITHUB" } });
      const deleteAfter = new Date(now.getTime() + DISCONNECT_GRACE_MS);
      await tx.workspaceGitHubDisconnect.create({ data: { id: randomUUID(), workspaceId, requestedByUserId: actorUserId, requestedAt: now, deleteAfter } });
      await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "GITHUB_DISCONNECT_SCHEDULED", affectedCount: repositoryCount, createdAt: now } });
      return { deleteAfter: deleteAfter.toISOString(), repositoryCount };
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw new ServiceError("CONFLICT", 409, "A GitHub disconnect is already scheduled for this workspace.");
    }
    throw error;
  }
}

export interface CancelWorkspaceGitHubDisconnectOptions {
  readonly db?: typeof prisma;
  readonly now?: Date;
  readonly getAccessToken?: (userId: string) => Promise<string>;
  readonly verifyAccessToken?: (token: string) => Promise<unknown>;
}

/** Reconnection is personal; it cancels only this workspace's pending deletion. */
export async function cancelWorkspaceGitHubDisconnect(
  actorUserId: string,
  workspaceId: string,
  options: CancelWorkspaceGitHubDisconnectOptions = {},
): Promise<{ canceled: boolean }> {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const getAccessToken = options.getAccessToken ?? getGitHubAccessTokenForUser;
  const verifyAccessToken = options.verifyAccessToken ?? getAuthenticatedGitHubUser;
  await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "RECONNECT_OWN_GITHUB");
  const account = await db.account.findFirst({ where: { userId: actorUserId, providerId: "github" }, select: { id: true } });
  if (!account) throw new ServiceError("BAD_REQUEST", 400, "Connect your GitHub account before canceling this disconnect.");
  const token = await getAccessToken(actorUserId);
  await verifyAccessToken(token);

  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "RECONNECT_OWN_GITHUB");
    const pending = await tx.workspaceGitHubDisconnect.findFirst({
      where: { workspaceId, canceledAt: null, completedAt: null },
      select: { id: true },
    });
    if (!pending) return { canceled: false };
    const updated = await tx.workspaceGitHubDisconnect.updateMany({
      where: { id: pending.id, canceledAt: null, completedAt: null },
      data: { canceledAt: now },
    });
    if (!updated.count) return { canceled: false };
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "GITHUB_DISCONNECT_CANCELLED", affectedCount: 0, createdAt: now } });
    return { canceled: true };
  });
}

export interface ProcessDueWorkspaceGitHubDisconnectsOptions {
  readonly db?: typeof prisma;
  readonly now?: Date;
  readonly limit?: number;
}

/**
 * Bounded cron worker. The database claim and workspace data deletion are one
 * transaction, while snapshot files are queued for durable retry after commit.
 */
export async function processDueWorkspaceGitHubDisconnects(
  options: ProcessDueWorkspaceGitHubDisconnectsOptions = {},
): Promise<{ processed: number; repositoriesDeleted: number; snapshotKeysQueued: number }> {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const due = await db.workspaceGitHubDisconnect.findMany({
    where: { deleteAfter: { lte: now }, canceledAt: null, completedAt: null },
    orderBy: { deleteAfter: "asc" },
    take: Math.min(Math.max(options.limit ?? 10, 1), 50),
    select: { id: true, workspaceId: true, requestedByUserId: true },
  });
  let processed = 0;
  let repositoriesDeleted = 0;
  let snapshotKeysQueued = 0;
  for (const item of due) {
    const deleted = await db.$transaction(async (tx) => {
      const claim = await tx.workspaceGitHubDisconnect.updateMany({
        where: { id: item.id, deleteAfter: { lte: now }, canceledAt: null, completedAt: null },
        data: { completedAt: now },
      });
      if (!claim.count) return null;
      const repositories = await tx.repository.findMany({ where: { workspaceId: item.workspaceId, provider: "GITHUB" }, select: { id: true } });
      const repositoryIds = repositories.map(({ id }) => id);
      const snapshots = repositoryIds.length
        ? await tx.graphSnapshot.findMany({ where: { repositoryId: { in: repositoryIds } }, select: { storageKey: true } })
        : [];
      const storageKeys = snapshots.map(({ storageKey }) => storageKey);
      if (storageKeys.length) await tx.workspaceSnapshotCleanupTask.create({ data: { id: randomUUID(), storageKeys } });
      await deleteRepositoriesWithDependencies(tx, repositoryIds);
      await tx.workspaceAuditLog.create({
        data: {
          id: randomUUID(),
          workspaceId: item.workspaceId,
          // The audit row records the member who requested the scheduled removal.
          actorUserId: item.requestedByUserId,
          action: "GITHUB_DISCONNECT_COMPLETED",
          affectedCount: repositoryIds.length,
          createdAt: now,
        },
      });
      return { repositoryCount: repositoryIds.length, snapshotKeyCount: storageKeys.length };
    });
    if (deleted !== null) {
      processed += 1;
      repositoriesDeleted += deleted.repositoryCount;
      snapshotKeysQueued += deleted.snapshotKeyCount;
    }
  }
  return { processed, repositoriesDeleted, snapshotKeysQueued };
}
