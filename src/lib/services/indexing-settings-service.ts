import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { WorkspaceRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { validateWorkspaceExclusionPatterns } from "@/lib/indexing/file-exclusions";
import { ServiceError } from "@/lib/services/errors";
import { filterReadableRepositoriesForUser, type RepositoryAccessDeps } from "@/lib/services/repository-access-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import { lockWorkspaceForMutation } from "@/lib/services/workspace-service";
import { can, type SettingsRole } from "@/lib/settings/permissions";
import type { IndexingSettingsData } from "@/lib/settings/indexing-fixture";

export const updateIndexingSettingsSchema = z.object({
  autoIndexOnNewCommit: z.boolean(),
  skipBuiltIns: z.boolean(),
  exclusionPatterns: z.string().max(40_000),
  historyRetentionDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]),
  version: z.iso.datetime({ message: "Workspace version is required." }),
}).strict();

export function validateIndexingSettingsInput(input: z.infer<typeof updateIndexingSettingsSchema>): void {
  const error = validateWorkspaceExclusionPatterns(input.exclusionPatterns);
  if (error) {
    throw new ServiceError("BAD_REQUEST", 400, `Line ${error.line}: ${error.reason}`, "exclusionPatterns");
  }
}

function toRole(role: WorkspaceRole): SettingsRole {
  return role;
}

function parseVersion(value: string): Date {
  const version = new Date(value);
  if (Number.isNaN(version.getTime())) throw new ServiceError("BAD_REQUEST", 400, "Workspace version is invalid.");
  return version;
}

export async function getWorkspaceIndexingSettings(
  actorUserId: string,
  workspaceId: string,
  db: typeof prisma = prisma,
  accessDeps?: RepositoryAccessDeps,
): Promise<IndexingSettingsData> {
  const membership = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "VIEW_SETTINGS");
  const [workspace, repositories] = await Promise.all([
    db.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true, name: true, slug: true, updatedAt: true,
        autoIndexOnNewCommit: true, skipBuiltIns: true, exclusionPatterns: true,
        historyRetentionDays: true,
      },
    }),
    db.repository.findMany({
      where: { workspaceId },
      select: {
        id: true, owner: true, name: true, fullName: true, externalId: true,
        indexingStatus: true, trackedBranchOverride: true, autoIndexOverride: true,
        exclusionPatternsOverride: true, syncUserId: true,
      },
    }),
  ]);
  if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");

  const readableResult = await filterReadableRepositoriesForUser(actorUserId, repositories, accessDeps);
  const readableIds = new Set(readableResult.repositories.map((repository) => repository.id));
  const readableRepos = repositories.filter((repository) => readableIds.has(repository.id));
  const activeJobs = readableRepos.length
    ? await db.repositoryIndexJob.findMany({
        where: {
          workspaceId,
          repositoryId: { in: readableRepos.map((repository) => repository.id) },
          status: { in: ["PENDING", "PROCESSING"] },
          batchId: { not: null },
        },
        select: { id: true, repositoryId: true, batchId: true, createdAt: true },
        orderBy: { createdAt: "desc" },
      })
    : [];

  let reindexProgress: IndexingSettingsData["status"]["reindex"] = null;
  const activeBatchId = activeJobs[0]?.batchId;
  if (activeBatchId) {
    const batch = await db.repositoryIndexJob.findMany({
      where: { workspaceId, batchId: activeBatchId, repositoryId: { in: readableRepos.map((repository) => repository.id) } },
      select: { status: true },
    });
    reindexProgress = {
      batchId: activeBatchId,
      total: batch.length,
      completed: batch.filter((job) => job.status === "COMPLETED").length,
      failed: batch.filter((job) => job.status === "FAILED").length,
      inProgress: batch.filter((job) => job.status === "PENDING" || job.status === "PROCESSING").length,
    };
  }

  const role = toRole(membership.role);
  const customRepositories = readableRepos.filter((repository) =>
    repository.trackedBranchOverride !== null ||
    repository.autoIndexOverride !== null ||
    repository.exclusionPatternsOverride !== null,
  );
  const failedRepositories = readableRepos
    .filter((repository) => repository.indexingStatus === "FAILED")
    .map((repository) => repository.fullName)
    .sort((left, right) => left.localeCompare(right));
  const defaultsCount = Math.max(0, readableRepos.length - customRepositories.length);

  return {
    workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug, role, updatedAt: workspace.updatedAt.toISOString() },
    settings: {
      autoIndexOnNewCommit: workspace.autoIndexOnNewCommit,
      skipBuiltIns: workspace.skipBuiltIns,
      exclusionPatterns: workspace.exclusionPatterns,
      historyRetentionDays: workspace.historyRetentionDays as 30 | 90 | 180 | 365,
    },
    repositories: {
      readableCount: readableRepos.length,
      items: readableRepos.map(({ id, fullName }) => ({ id, fullName })),
      defaultsCount,
      customNames: customRepositories.map((repository) => repository.fullName).sort((left, right) => left.localeCompare(right)),
      failedNames: failedRepositories,
      failedCount: failedRepositories.length,
      unassignedSyncCount: readableRepos.filter((repository) => repository.syncUserId === null).length,
    },
    status: { reindex: reindexProgress },
    permissions: { canEdit: can(role, "EDIT_SETTINGS"), canReindex: can(role, "INDEX_REPOSITORIES") },
  };
}

export async function updateWorkspaceIndexingSettings(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<{ settings: IndexingSettingsData["settings"]; updatedAt: string; retentionDaysReduced: boolean }> {
  const input = updateIndexingSettingsSchema.parse(rawInput);
  validateIndexingSettingsInput(input);
  await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "EDIT_SETTINGS");
  const expectedVersion = parseVersion(input.version);

  const current = await db.workspace.findUnique({ where: { id: workspaceId }, select: { historyRetentionDays: true } });
  if (!current) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  const updated = await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "EDIT_SETTINGS");
    const result = await tx.workspace.updateMany({
      where: { id: workspaceId, updatedAt: expectedVersion },
      data: {
        autoIndexOnNewCommit: input.autoIndexOnNewCommit,
        skipBuiltIns: input.skipBuiltIns,
        exclusionPatterns: input.exclusionPatterns,
        historyRetentionDays: input.historyRetentionDays,
      },
    });
    if (!result.count) throw new ServiceError("CONFLICT", 409, "Workspace settings changed since you opened this page. Refresh and try again.");
    await tx.workspaceAuditLog.create({
      data: { workspaceId, actorUserId, action: "INDEXING_SETTINGS_UPDATED" },
    });
    return tx.workspace.findUnique({
      where: { id: workspaceId },
      select: { autoIndexOnNewCommit: true, skipBuiltIns: true, exclusionPatterns: true, historyRetentionDays: true, updatedAt: true },
    });
  });
  if (!updated) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  return {
    settings: {
      autoIndexOnNewCommit: updated.autoIndexOnNewCommit,
      skipBuiltIns: updated.skipBuiltIns,
      exclusionPatterns: updated.exclusionPatterns,
      historyRetentionDays: updated.historyRetentionDays as 30 | 90 | 180 | 365,
    },
    updatedAt: updated.updatedAt.toISOString(),
    retentionDaysReduced: input.historyRetentionDays < current.historyRetentionDays,
  };
}

export async function queueWorkspaceReindex(
  actorUserId: string,
  workspaceId: string,
  db: typeof prisma = prisma,
  accessDeps?: RepositoryAccessDeps,
): Promise<{ queuedCount: number; activeCount: number; batchId: string | null }> {
  await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "INDEX_REPOSITORIES");
  const candidates = await db.repository.findMany({
    where: {
      workspaceId,
      trackedBranchOverride: null,
      autoIndexOverride: null,
      exclusionPatternsOverride: null,
    },
    select: { id: true, owner: true, name: true, fullName: true, externalId: true },
  });
  const readable = await filterReadableRepositoriesForUser(actorUserId, candidates, accessDeps);
  const candidateIds = readable.repositories.map(({ id }) => id);
  if (!candidateIds.length) return { queuedCount: 0, activeCount: 0, batchId: null };
  const batchId = randomUUID();
  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "INDEX_REPOSITORIES");
    const currentRepositories = await tx.repository.findMany({
      where: { id: { in: candidateIds }, workspaceId },
      select: { id: true },
    });
    const currentIds = currentRepositories.map(({ id }) => id);
    if (!currentIds.length) return { queuedCount: 0, activeCount: 0, batchId: null };
    const inProgress = await tx.repositoryIndexJob.count({
      where: { workspaceId, repositoryId: { in: currentIds }, status: { in: ["PENDING", "PROCESSING"] } },
    });
    if (inProgress) return { queuedCount: 0, activeCount: inProgress, batchId: null };
    const result = await tx.repositoryIndexJob.createMany({
      data: currentIds.map((repositoryId) => ({ workspaceId, repositoryId, requestedByUserId: actorUserId, batchId, kind: "WORKSPACE_REINDEX" as const })),
      skipDuplicates: true,
    });
    if (result.count) {
      await tx.workspaceAuditLog.create({
        data: { workspaceId, actorUserId, action: "WORKSPACE_REINDEX_QUEUED", affectedCount: result.count },
      });
    }
    const activeCount = await tx.repositoryIndexJob.count({
      where: { workspaceId, repositoryId: { in: currentIds }, status: { in: ["PENDING", "PROCESSING"] } },
    });
    return { queuedCount: result.count, activeCount, batchId: result.count ? batchId : null };
  });
}

export async function queueAutomaticIndexJob(
  workspaceId: string,
  repositoryId: string,
  db: typeof prisma = prisma,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const repository = await tx.repository.findUnique({
      where: { id_workspaceId: { id: repositoryId, workspaceId } },
      select: { syncUserId: true },
    });
    if (!repository?.syncUserId) return false;
    const membership = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: repository.syncUserId } },
      select: { id: true },
    });
    if (!membership) return false;
    const result = await tx.repositoryIndexJob.createMany({
      data: [{ workspaceId, repositoryId, requestedByUserId: null, kind: "AUTO_UPDATE" }],
      skipDuplicates: true,
    });
    return result.count > 0;
  });
}

