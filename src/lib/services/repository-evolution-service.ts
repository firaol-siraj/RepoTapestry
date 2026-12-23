import "server-only";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { canUserReadRepository } from "@/lib/services/repository-access-service";
import { requireWorkspaceMembership } from "@/lib/services/workspace-service";
import type { RepositoryAccessDeps } from "@/lib/services/repository-access-service";

export interface EvolutionGraphState {
  readonly kind: string | null;
  readonly name: string | null;
  readonly qualifiedName: string | null;
  readonly filePath: string | null;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly signature: string | null;
  readonly source: string | null;
  readonly target: string | null;
  readonly edgeType: string | null;
}

export interface EvolutionGraphChange {
  readonly id: string;
  readonly entityType: string;
  readonly entityKey: string;
  readonly changeType: string;
  readonly beforeState: EvolutionGraphState | null;
  readonly afterState: EvolutionGraphState | null;
}

export interface EvolutionFileChange {
  readonly path: string;
  readonly addedNodes: number;
  readonly modifiedNodes: number;
  readonly deletedNodes: number;
}

export interface EvolutionInvestigationImpact {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly citations: readonly {
    readonly filePath: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly changed: boolean;
  }[];
}

export interface RepositoryEvolutionRevisionDetail {
  readonly repository: {
    readonly id: string;
    readonly fullName: string;
    readonly owner: string;
    readonly name: string;
    readonly url: string;
  };
  readonly revision: {
    readonly id: string;
    readonly commitSha: string;
    readonly branch: string | null;
    readonly message: string | null;
    readonly authorName: string | null;
    readonly committedAt: string | null;
    readonly indexingStatus: string;
  };
  readonly changes: readonly EvolutionGraphChange[];
  readonly files: readonly EvolutionFileChange[];
  readonly modules: readonly string[];
  readonly symbols: readonly string[];
  readonly dependencies: readonly string[];
  readonly investigations: readonly EvolutionInvestigationImpact[];
  readonly totalGraphChanges: number;
}

export async function requireReadableEvolutionRepository(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  deps: {
    readonly db?: typeof prisma;
    readonly requireMembership?: typeof requireWorkspaceMembership;
    readonly canRead?: typeof canUserReadRepository;
    readonly accessDeps?: RepositoryAccessDeps;
  } = {},
) {
  const db = deps.db ?? prisma;
  await (deps.requireMembership ?? requireWorkspaceMembership)(db, actorUserId, workspaceId);
  const repository = await db.repository.findUnique({
    where: { id_workspaceId: { id: repositoryId, workspaceId } },
    select: {
      id: true,
      owner: true,
      name: true,
      fullName: true,
      externalId: true,
      defaultBranch: true,
      indexingStatus: true,
      aiExcluded: true,
      contentCommitSha: true,
      currentRevision: { select: { commitSha: true } },
      workspace: { select: { slug: true, aiInvestigationsEnabled: true } },
    },
  });
  if (!repository) throw new ServiceError("NOT_FOUND", 404, "Repository not found.");

  const access = await (deps.canRead ?? canUserReadRepository)(actorUserId, repository, deps.accessDeps);
  if (!access.allowed) {
    throw new ServiceError("FORBIDDEN", 403, "GitHub read access to this repository is required to view its evolution.");
  }
  return repository;
}

function readState(value: unknown): EvolutionGraphState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const stringField = (key: string) => typeof row[key] === "string" ? row[key] as string : null;
  const numberField = (key: string) => typeof row[key] === "number" && Number.isFinite(row[key]) ? row[key] as number : null;
  return {
    kind: stringField("kind"),
    name: stringField("name"),
    qualifiedName: stringField("qualifiedName"),
    filePath: stringField("filePath"),
    startLine: numberField("startLine"),
    endLine: numberField("endLine"),
    signature: stringField("signature"),
    source: stringField("sourceExternalKey"),
    target: stringField("targetExternalKey"),
    edgeType: stringField("type"),
  };
}

function displayName(state: EvolutionGraphState): string | null {
  return state.qualifiedName ?? state.name;
}

/**
 * Loads the stored graph-level changes for a revision and the investigations
 * that cite files touched by those graph changes. It intentionally does not
 * label structural graph data as a source-code patch or generated AI summary.
 */
export async function getRepositoryEvolutionRevisionDetail(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  revisionId: string,
  deps: {
    readonly db?: typeof prisma;
    readonly canRead?: typeof canUserReadRepository;
    readonly accessDeps?: RepositoryAccessDeps;
  } = {},
): Promise<RepositoryEvolutionRevisionDetail> {
  const db = deps.db ?? prisma;
  const repository = await requireReadableEvolutionRepository(actorUserId, workspaceId, repositoryId, deps);

  const revision = await db.repositoryRevision.findFirst({
    where: { id: revisionId, repositoryId },
    select: {
      id: true,
      commitSha: true,
      branch: true,
      message: true,
      authorName: true,
      committedAt: true,
      indexingStatus: true,
      graphChanges: {
        orderBy: [{ entityType: "asc" }, { entityKey: "asc" }],
        take: 250,
        select: {
          id: true,
          entityType: true,
          entityKey: true,
          changeType: true,
          beforeState: true,
          afterState: true,
        },
      },
      _count: { select: { graphChanges: true } },
    },
  });
  if (!revision) throw new ServiceError("NOT_FOUND", 404, "Revision not found.");

  const changes: EvolutionGraphChange[] = revision.graphChanges.map((change) => ({
    id: change.id,
    entityType: change.entityType,
    entityKey: change.entityKey,
    changeType: change.changeType,
    beforeState: readState(change.beforeState),
    afterState: readState(change.afterState),
  }));

  const filesByPath = new Map<string, { addedNodes: number; modifiedNodes: number; deletedNodes: number }>();
  const modules = new Set<string>();
  const symbols = new Set<string>();
  const dependencies = new Set<string>();
  const changedPaths = new Set<string>();
  const symbolKinds = new Set(["FUNCTION", "METHOD", "CLASS", "INTERFACE", "STRUCT", "ENUM", "VARIABLE", "CONSTANT", "TYPE_ALIAS", "PROPERTY"]);

  for (const change of changes) {
    const states = [change.beforeState, change.afterState].filter((state): state is EvolutionGraphState => state !== null);
    for (const state of states) {
      if (state.filePath) {
        changedPaths.add(state.filePath);
        const counts = filesByPath.get(state.filePath) ?? { addedNodes: 0, modifiedNodes: 0, deletedNodes: 0 };
        if (change.changeType === "ADDED") counts.addedNodes++;
        else if (change.changeType === "MODIFIED") counts.modifiedNodes++;
        else if (change.changeType === "DELETED") counts.deletedNodes++;
        filesByPath.set(state.filePath, counts);
      }
      if (state.kind === "MODULE" && displayName(state)) modules.add(displayName(state)!);
      if (state.kind && symbolKinds.has(state.kind) && displayName(state)) symbols.add(displayName(state)!);
    }
    if (change.entityType === "EDGE") {
      const before = change.beforeState;
      const after = change.afterState;
      const state = after ?? before;
      if (state) {
        const source = state.source?.split("::").at(-1) ?? state.source ?? "Unknown source";
        const target = state.target?.split("::").at(-1) ?? state.target ?? "Unknown target";
        dependencies.add(`${source} → ${target}${state.edgeType ? ` · ${state.edgeType.toLowerCase()}` : ""}`);
      }
    }
  }

  const paths = [...changedPaths];
  const investigationRows = paths.length
    ? await db.investigation.findMany({
        where: {
          repositoryId,
          citations: { some: { filePath: { in: paths } } },
        },
        orderBy: [{ updatedAt: "desc" }],
        take: 8,
        select: {
          id: true,
          title: true,
          updatedAt: true,
          citations: {
            where: { filePath: { in: paths } },
            select: { filePath: true, startLine: true, endLine: true, changed: true },
          },
        },
      })
    : [];

  return {
    repository: {
      id: repository.id,
      fullName: repository.fullName,
      owner: repository.owner,
      name: repository.name,
      url: `https://github.com/${repository.owner}/${repository.name}`,
    },
    revision: {
      id: revision.id,
      commitSha: revision.commitSha,
      branch: revision.branch,
      message: revision.message,
      authorName: revision.authorName,
      committedAt: revision.committedAt?.toISOString() ?? null,
      indexingStatus: revision.indexingStatus,
    },
    changes,
    files: [...filesByPath.entries()].map(([path, counts]) => ({ path, ...counts })).sort((a, b) => a.path.localeCompare(b.path)),
    modules: [...modules].sort((a, b) => a.localeCompare(b)),
    symbols: [...symbols].sort((a, b) => a.localeCompare(b)).slice(0, 16),
    dependencies: [...dependencies].sort((a, b) => a.localeCompare(b)),
    investigations: investigationRows.map((investigation) => ({
      id: investigation.id,
      title: investigation.title,
      updatedAt: investigation.updatedAt.toISOString(),
      citations: investigation.citations.map((citation) => ({
        filePath: citation.filePath,
        startLine: citation.startLine,
        endLine: citation.endLine,
        changed: citation.changed,
      })),
    })),
    totalGraphChanges: revision._count.graphChanges,
  };
}
