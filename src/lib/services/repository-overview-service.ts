import "server-only";
import type { GraphNodeKind, IndexingStatus, WorkspaceRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { listRepositoriesForWorkspace, type RepositorySummary } from "@/lib/services/repository-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";
import { isRepositoryOutOfDate } from "@/lib/repositories/freshness";

export interface RepositoryOverviewWorkspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: WorkspaceRole;
}

export interface RepositoryOverviewInvestigation {
  readonly id: string;
  readonly title: string;
  readonly evidenceCount: number;
  readonly updatedAt: string;
}

/**
 * UI / API / service / data counts. Null means the index does not store
 * those classifications, so the UI must not invent a breakdown.
 */
export interface RepositoryModuleCategories {
  readonly ui: number;
  readonly api: number;
  readonly service: number;
  readonly data: number;
}

/**
 * Whether the stored graph can be confirmed against the current revision snapshot.
 * Remote-head drift is not represented here; that comparison is not stored.
 */
export type RepositoryGraphAlignment = "matched" | "mismatched" | "unknown";

export interface RepositoryOverviewItem {
  readonly id: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceSlug: string;
  readonly workspaceRole: WorkspaceRole;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly aiExcluded: boolean;
  readonly branch: string | null;
  readonly commit: string | null;
  readonly indexingStatus: IndexingStatus;
  readonly indexingError: string | null;
  readonly indexTruncated: boolean;
  readonly indexedFileCount: number | null;
  readonly graphNodeCount: number;
  readonly symbolNodeCount: number;
  readonly moduleNodeCount: number;
  readonly moduleCategories: RepositoryModuleCategories | null;
  readonly lastIndexedAt: string | null;
  readonly updatedAt: string;
  readonly activityAt: string;
  readonly revisionIndexingStatus: IndexingStatus | null;
  readonly revisionErrorMessage: string | null;
  readonly snapshotNodeCount: number | null;
  readonly graphAlignment: RepositoryGraphAlignment;
  readonly isOutOfDate: boolean;
  readonly remoteHeadCheckedAt: string | null;
  readonly canManage: boolean;
  readonly investigations: readonly RepositoryOverviewInvestigation[];
}

const SYMBOL_NODE_KINDS = new Set<GraphNodeKind>([
  "NAMESPACE",
  "CLASS",
  "INTERFACE",
  "STRUCT",
  "ENUM",
  "FUNCTION",
  "METHOD",
  "VARIABLE",
  "CONSTANT",
  "TYPE_ALIAS",
  "PROPERTY",
]);

/**
 * Loads only repositories from workspaces the signed-in user belongs to.
 * Counts come from the indexed graph; unsupported architecture classifications
 * are intentionally not inferred from repository names or code paths.
 */
export async function getRepositoryOverviewForUser(
  actorUserId: string,
  workspaceId: string,
): Promise<{ workspace: RepositoryOverviewWorkspace; repositories: RepositoryOverviewItem[] }> {
  const workspaces = await listWorkspacesForUser(actorUserId);
  const workspace = workspaces.find((item) => item.id === workspaceId);

  if (!workspace) {
    throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  }

  const summaries = await listRepositoriesForWorkspace(actorUserId, workspace.id);
  if (!summaries.length) {
    return {
      workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug, role: workspace.role },
      repositories: [],
    };
  }

  const repositoryIds = summaries.map((repository) => repository.id);
  const revisionIds = summaries.flatMap((repository) => repository.currentRevisionId ? [repository.currentRevisionId] : []);

  const [revisions, snapshots, nodeGroups, investigations, remoteHeads] = await Promise.all([
    revisionIds.length
      ? prisma.repositoryRevision.findMany({
          where: { id: { in: revisionIds } },
          select: {
            id: true,
            commitSha: true,
            branch: true,
            indexingStatus: true,
            errorMessage: true,
          },
        })
      : Promise.resolve([]),
    revisionIds.length
      ? prisma.graphSnapshot.findMany({
          where: { revisionId: { in: revisionIds } },
          select: { revisionId: true, nodeCount: true },
        })
      : Promise.resolve([]),
    prisma.graphNode.groupBy({
      by: ["repositoryId", "kind"],
      where: { repositoryId: { in: repositoryIds } },
      _count: { _all: true },
    }),
    prisma.investigation.findMany({
      where: { workspaceId: workspace.id, repositoryId: { in: repositoryIds } },
      orderBy: [{ updatedAt: "desc" }],
      select: {
        id: true,
        repositoryId: true,
        title: true,
        updatedAt: true,
        messages: { select: { _count: { select: { evidence: true } } } },
        _count: { select: { citations: true } },
      },
    }),
    prisma.repository.findMany({
      where: { id: { in: repositoryIds }, workspaceId: workspace.id },
      select: { id: true, lastCheckedHeadSha: true, lastHeadCheckAt: true },
    }),
  ]);

  const revisionById = new Map(revisions.map((revision) => [revision.id, revision]));
  const snapshotByRevisionId = new Map(snapshots.map((snapshot) => [snapshot.revisionId, snapshot]));
  const countsByRepository = new Map<string, Map<GraphNodeKind, number>>();
  for (const group of nodeGroups) {
    const kindCounts = countsByRepository.get(group.repositoryId) ?? new Map<GraphNodeKind, number>();
    kindCounts.set(group.kind, group._count._all);
    countsByRepository.set(group.repositoryId, kindCounts);
  }
  const investigationsByRepository = new Map<string, typeof investigations>();
  for (const investigation of investigations) {
    const rows = investigationsByRepository.get(investigation.repositoryId) ?? [];
    if (rows.length < 4) rows.push(investigation);
    investigationsByRepository.set(investigation.repositoryId, rows);
  }
  const remoteHeadByRepositoryId = new Map(remoteHeads.map((row) => [row.id, row]));

  return {
    workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug, role: workspace.role },
    repositories: summaries.map((repository: RepositorySummary) => {
      const revision = repository.currentRevisionId ? revisionById.get(repository.currentRevisionId) : undefined;
      const snapshot = revision ? snapshotByRevisionId.get(revision.id) : undefined;
      const kindCounts = countsByRepository.get(repository.id) ?? new Map<GraphNodeKind, number>();
      const indexedFileCount = repository.currentRevisionId ? kindCounts.get("FILE") ?? 0 : null;
      const symbolNodeCount = [...SYMBOL_NODE_KINDS].reduce((total, kind) => total + (kindCounts.get(kind) ?? 0), 0);
      const investigationRows = investigationsByRepository.get(repository.id) ?? [];
      const activityAt = latestTimestamp([
        repository.updatedAt,
        repository.lastIndexedAt,
        investigationRows[0]?.updatedAt ?? null,
      ]);
      const graphAlignment = resolveGraphAlignment(
        repository.indexingStatus,
        revision?.indexingStatus ?? null,
        snapshot?.nodeCount ?? null,
        repository.graphNodeCount,
      );
      const remoteHead = remoteHeadByRepositoryId.get(repository.id);

      return {
        id: repository.id,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        workspaceSlug: workspace.slug,
        workspaceRole: workspace.role,
        owner: repository.owner,
        name: repository.name,
        fullName: repository.fullName,
        defaultBranch: repository.defaultBranch,
        aiExcluded: repository.aiExcluded,
        branch: revision?.branch ?? null,
        commit: revision?.commitSha ?? null,
        indexingStatus: repository.indexingStatus,
        indexingError: repository.indexingError ?? revision?.errorMessage ?? null,
        indexTruncated: repository.indexTruncated,
        indexedFileCount,
        graphNodeCount: repository.graphNodeCount,
        symbolNodeCount,
        moduleNodeCount: kindCounts.get("MODULE") ?? 0,
        moduleCategories: null,
        lastIndexedAt: repository.lastIndexedAt?.toISOString() ?? null,
        updatedAt: repository.updatedAt.toISOString(),
        activityAt: activityAt.toISOString(),
        revisionIndexingStatus: revision?.indexingStatus ?? null,
        revisionErrorMessage: revision?.errorMessage ?? null,
        snapshotNodeCount: snapshot?.nodeCount ?? null,
        graphAlignment,
        isOutOfDate: isRepositoryOutOfDate(revision?.commitSha, remoteHead?.lastCheckedHeadSha),
        remoteHeadCheckedAt: remoteHead?.lastHeadCheckAt?.toISOString() ?? null,
        canManage: workspace.role === "OWNER" || workspace.role === "ADMIN",
        investigations: investigationRows.map((investigation) => ({
          id: investigation.id,
          title: investigation.title,
          evidenceCount: investigation._count.citations + investigation.messages.reduce((count, message) => count + message._count.evidence, 0),
          updatedAt: investigation.updatedAt.toISOString(),
        })),
      };
    }),
  };
}

function latestTimestamp(values: readonly (Date | null | undefined)[]): Date {
  let latest = new Date(0);
  for (const value of values) {
    if (value && value.getTime() > latest.getTime()) latest = value;
  }
  return latest.getTime() === 0 ? new Date() : latest;
}

function resolveGraphAlignment(
  repositoryStatus: IndexingStatus,
  revisionStatus: IndexingStatus | null,
  snapshotNodeCount: number | null,
  graphNodeCount: number,
): RepositoryGraphAlignment {
  if (repositoryStatus !== "READY" || revisionStatus !== "READY" || snapshotNodeCount === null) {
    return "unknown";
  }
  return snapshotNodeCount === graphNodeCount ? "matched" : "mismatched";
}
