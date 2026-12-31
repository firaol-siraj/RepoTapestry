import "server-only";
import { z } from "zod";
import type { WorkspaceRole } from "@/generated/prisma/client";
import { getAiProviderConfig } from "@/lib/ai/provider";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { filterReadableRepositoriesForUser, type RepositoryAccessDeps } from "@/lib/services/repository-access-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import { lockWorkspaceForMutation } from "@/lib/services/workspace-service";
import { MAX_INDEXED_TEXT_FILE_BYTES } from "@/lib/indexing/file-exclusions";
import { can, type SettingsRole } from "@/lib/settings/permissions";
import type { AIDataSettingsData } from "@/lib/settings/ai-data-fixture";

export const updateAIDataSettingsSchema = z.object({
  enabled: z.boolean(),
  version: z.iso.datetime({ message: "Workspace version is required." }),
}).strict();

export const deleteWorkspaceInvestigationsSchema = z.object({
  slug: z.string().min(1).max(40),
}).strict();

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  ollama: "Ollama",
  stub: "Local test provider",
};

function configuredPrivacyTermsUrl(): string | null {
  const raw = process.env.PRIVACY_TERMS_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function expectedVersion(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ServiceError("BAD_REQUEST", 400, "Workspace version is invalid.");
  return date;
}

function toSettingsRole(role: WorkspaceRole): SettingsRole {
  return role;
}

export async function getWorkspaceAIDataSettings(
  actorUserId: string,
  workspaceId: string,
  db: typeof prisma = prisma,
  accessDeps?: RepositoryAccessDeps,
): Promise<AIDataSettingsData> {
  const membership = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "VIEW_SETTINGS");
  const [workspace, allExcludedCount, excludedRepositories, savedInvestigationCount] = await Promise.all([
    db.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, name: true, slug: true, updatedAt: true, aiInvestigationsEnabled: true, skipBuiltIns: true, exclusionPatterns: true },
    }),
    db.repository.count({ where: { workspaceId, aiExcluded: true } }),
    db.repository.findMany({
      where: { workspaceId, aiExcluded: true },
      select: { id: true, owner: true, name: true, fullName: true, externalId: true },
    }),
    db.investigation.count({ where: { workspaceId } }),
  ]);
  if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");

  const readable = await filterReadableRepositoriesForUser(actorUserId, excludedRepositories, accessDeps);
  const provider = getAiProviderConfig();
  const role = toSettingsRole(membership.role);
  const visibleNames = readable.repositories.map((repository) => repository.fullName).sort((a, b) => a.localeCompare(b));

  return {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      role,
      updatedAt: workspace.updatedAt.toISOString(),
    },
    aiInvestigationsEnabled: workspace.aiInvestigationsEnabled,
    savedInvestigationCount,
    excludedRepositories: {
      totalCount: allExcludedCount,
      visibleNames,
      hiddenCount: Math.max(0, allExcludedCount - visibleNames.length),
    },
    // Workspace glob settings will be added by the Indexing page phase. No pattern field exists yet.
    workspacePatternsConfigured: Boolean(workspace.exclusionPatterns.trim()),
    indexingExclusions: { skipBuiltIns: workspace.skipBuiltIns },
    provider: {
      name: provider ? PROVIDER_NAMES[provider.provider] ?? provider.provider : "No AI provider is configured",
      configured: provider !== null,
      termsVerified: process.env.AI_DATA_TERMS_VERIFIED === "true",
      privacyTermsUrl: configuredPrivacyTermsUrl(),
    },
    permissions: {
      canEdit: can(role, "EDIT_SETTINGS"),
      canDelete: can(role, "DELETE_SAVED_INVESTIGATIONS"),
    },
  };
}

export async function updateWorkspaceAIInvestigations(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<{ enabled: boolean; updatedAt: string }> {
  const input = updateAIDataSettingsSchema.parse(rawInput);
  const version = expectedVersion(input.version);
  await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "EDIT_SETTINGS");
    const result = await tx.workspace.updateMany({
      where: { id: workspaceId, updatedAt: version },
      data: { aiInvestigationsEnabled: input.enabled },
    });
    if (!result.count) {
      throw new ServiceError("CONFLICT", 409, "Workspace settings changed since you opened this page. Refresh and try again.");
    }
    await tx.workspaceAuditLog.create({
      data: {
        workspaceId,
        actorUserId,
        action: input.enabled ? "AI_INVESTIGATIONS_ENABLED" : "AI_INVESTIGATIONS_PAUSED",
      },
    });
  });
  const workspace = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { aiInvestigationsEnabled: true, updatedAt: true },
  });
  if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  return { enabled: workspace.aiInvestigationsEnabled, updatedAt: workspace.updatedAt.toISOString() };
}

export async function deleteWorkspaceSavedInvestigations(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<{ deletedCount: number }> {
  const input = deleteWorkspaceInvestigationsSchema.parse(rawInput);
  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireSettingsWorkspaceMembership(
      actorUserId,
      workspaceId,
      tx,
      "DELETE_SAVED_INVESTIGATIONS",
      "Only workspace owners can delete saved investigations.",
    );
    const workspace = await tx.workspace.findUnique({
      where: { id: workspaceId },
      select: { slug: true },
    });
    if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
    if (workspace.slug !== input.slug) {
      throw new ServiceError("BAD_REQUEST", 400, "The workspace slug does not match.");
    }

    const deleted = await tx.investigation.deleteMany({ where: { workspaceId } });
    await tx.workspaceAuditLog.create({
      data: {
        workspaceId,
        actorUserId,
        action: "AI_INVESTIGATIONS_DELETED",
        affectedCount: deleted.count,
      },
    });
    return { deletedCount: deleted.count };
  });
}

export function indexedTextLimitLabel(): string {
  return `${Math.floor(MAX_INDEXED_TEXT_FILE_BYTES / 1024)} KB`;
}
