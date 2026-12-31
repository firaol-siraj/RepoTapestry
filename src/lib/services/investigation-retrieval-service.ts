import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import {
  buildModuleArchitectureGraph,
  classifyFileLayer,
  type ComputedModuleGraph,
} from "@/lib/architecture/module-classifier";
import type { ArchitectureGraphEdge, ArchitectureGraphNode } from "@/lib/architecture/types";
import { isAiExcludedFile, isSecretLookingFilePath } from "@/lib/indexing/file-exclusions";
import {
  DEFAULT_WINDOW_OVERLAP_LINES,
  expandSourceWindowsForRange,
  extractApiRouteHints,
  type GraphAnchorRole,
  isFileInScope,
  MAX_SOURCE_WINDOW_LINES,
  normalizeScopePrefix,
  rankSourceWindows,
  type InvestigationQuery,
  type RetrievalDecision,
  type SourceAnchor,
  type SourceWindow,
} from "@/lib/investigations/retrieval";
import type { InvestigationRelationship } from "@/lib/investigations/types";
import {
  normalizeEdgeConfidence,
  type EdgeConfidence,
  type ParsedGraphEdge,
  type ParsedGraphNode,
} from "@/lib/parsing/graph-types";

export interface RetrievedRelationship extends InvestigationRelationship {
  readonly filePath: string;
  readonly line: number;
  readonly targetFilePath?: string;
  readonly isExecutionEdge?: boolean;
  readonly confidence?: EdgeConfidence;
}

export interface ExternalDependencyLead {
  readonly filePath: string;
  readonly qualifiedName: string;
  readonly reason: "outside-scope" | "unresolved";
}

export interface TracedGraphNode {
  readonly id: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: string;
  readonly filePath: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
}

export interface GraphExecutionTraceResult {
  readonly visitedNodeIds: readonly string[];
  readonly nodes: readonly TracedGraphNode[];
  readonly relationships: readonly RetrievedRelationship[];
  readonly orderedPaths: readonly (readonly string[])[];
  readonly externalLeads: readonly ExternalDependencyLead[];
  readonly truncated: boolean;
}

export interface RepositoryArchitectureSummary {
  readonly graphCurrent: boolean;
  readonly modules: readonly ArchitectureGraphNode[];
  readonly moduleEdges: readonly ArchitectureGraphEdge[];
  readonly entryPoints: {
    readonly ui: readonly string[];
    readonly api: readonly string[];
    readonly service: readonly string[];
    readonly data: readonly string[];
  };
}

export interface TargetedRetrievalTarget {
  readonly filePath?: string;
  readonly symbolName?: string;
  readonly lineHint?: number;
}

const DEFAULT_BFS_MAX_DEPTH = 3;
const DEFAULT_BFS_MAX_NODES = 40;
const DEFAULT_BFS_MAX_EDGES = 80;

const EXECUTION_EDGE_TYPES = new Set(["CALLS"]);
const FALLBACK_DEPENDENCY_EDGE_TYPES = new Set(["IMPORTS", "DEPENDS_ON", "EXTENDS", "IMPLEMENTS"]);

function isComponentReferenceEdge(edgeType: string, metadata: unknown): boolean {
  if (edgeType !== "REFERENCES" || !metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return false;
  }
  return (metadata as Record<string, unknown>).componentUsage === true;
}

type ScopeFilterClause = { OR: Array<{ filePath: string } | { filePath: { startsWith: string } }> };

function buildScopePrismaFilter(scope: string | null | undefined): ScopeFilterClause | undefined {
  const normalized = normalizeScopePrefix(scope);
  if (!normalized) return undefined;
  return {
    OR: [
      { filePath: normalized },
      { filePath: { startsWith: `${normalized}/` } },
    ],
  };
}

function combineScopeAndOr<T extends Record<string, unknown>>(
  scopeFilter: ScopeFilterClause | undefined,
  orConditions: readonly T[],
): Record<string, unknown> {
  if (scopeFilter && orConditions.length) {
    return { AND: [scopeFilter, { OR: [...orConditions] }] };
  }
  if (scopeFilter) return scopeFilter;
  if (orConditions.length) return { OR: [...orConditions] };
  return {};
}

function confirmedSites(metadata: unknown): Array<{ filePath: string; line: number; confidence: EdgeConfidence }> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const value = metadata as Record<string, unknown>;
  const isConfirmed = (confidence: unknown, status: unknown): EdgeConfidence | null => {
    if (status === "unresolved") return null;
    if (confidence !== "confirmed" && confidence !== "verified") return null;
    return normalizeEdgeConfidence(confidence, "confirmed", "resolved");
  };
  if (Array.isArray(value.evidenceSites) && value.evidenceSites.length) {
    return value.evidenceSites.flatMap((raw: unknown) => {
      if (!raw || typeof raw !== "object") return [];
      const site = raw as Record<string, unknown>;
      const conf = isConfirmed(site.confidence ?? value.confidence, site.resolutionStatus ?? value.resolutionStatus);
      if (typeof site.filePath !== "string" || !Number.isSafeInteger(site.line) || !conf) return [];
      return (site.line as number) > 0 ? [{ filePath: site.filePath, line: site.line as number, confidence: conf }] : [];
    });
  }
  const conf = isConfirmed(value.confidence, value.resolutionStatus);
  if (typeof value.sourceFilePath !== "string" || !Number.isSafeInteger(value.sourceLine) || !conf) return [];
  return (value.sourceLine as number) > 0
    ? [{ filePath: value.sourceFilePath, line: value.sourceLine as number, confidence: conf }]
    : [];
}

async function isRepositoryGraphCurrent(
  db: Prisma.TransactionClient,
  repositoryId: string,
  revisionId: string,
  commitSha: string,
): Promise<boolean> {
  const repository = await db.repository.findUnique({
    where: { id: repositoryId },
    select: { currentRevisionId: true, contentCommitSha: true, currentRevision: { select: { commitSha: true } } },
  });
  return Boolean(
    repository
    && repository.currentRevisionId === revisionId
    && (repository.contentCommitSha ?? repository.currentRevision?.commitSha) === commitSha,
  );
}

/** Rank ambiguous nodes sharing a symbol name, preferring implementations in relevant layers. */
export function rankAmbiguousNodes<T extends {
  name: string;
  kind: string;
  filePath: string;
  startLine: number | null;
  endLine: number | null;
}>(nodes: readonly T[], query?: InvestigationQuery): T[] {
  const kindWeight: Record<string, number> = {
    FUNCTION: 4,
    METHOD: 4,
    COMPONENT: 4,
    CLASS: 3,
    CONSTANT: 2,
    VARIABLE: 1,
    INTERFACE: 0,
    TYPE_ALIAS: 0,
  };
  return [...nodes].sort((a, b) => {
    const aImpl = a.startLine !== null && a.endLine !== null && a.endLine > a.startLine ? 3 : 0;
    const bImpl = b.startLine !== null && b.endLine !== null && b.endLine > b.startLine ? 3 : 0;
    const aKind = kindWeight[a.kind] ?? 1;
    const bKind = kindWeight[b.kind] ?? 1;
    const aTermHit = query?.terms.some((t) => a.filePath.toLowerCase().includes(t.toLowerCase())) ? 2 : 0;
    const bTermHit = query?.terms.some((t) => b.filePath.toLowerCase().includes(t.toLowerCase())) ? 2 : 0;
    const scoreDiff = (bImpl + bKind + bTermHit) - (aImpl + aKind + aTermHit);
    if (scoreDiff !== 0) return scoreDiff;
    return a.filePath.localeCompare(b.filePath) || (a.startLine ?? 0) - (b.startLine ?? 0);
  });
}

/**
 * Bounded directed BFS over GraphEdge starting from seed nodes.
 * - CALLS and confirmed component REFERENCES represent execution / composition flow.
 * - IMPORTS / DEPENDS_ON / EXTENDS / IMPLEMENTS are dependency fallbacks, not runtime execution proof.
 * - Handles cycles, duplicate edges, traversal limits, and strict scope boundaries.
 */
export async function traceGraphExecutionPaths(input: {
  db: Prisma.TransactionClient;
  repositoryId: string;
  seedNodes: readonly TracedGraphNode[];
  scope?: string | null;
  maxDepth?: number;
  maxNodes?: number;
  maxEdges?: number;
  includeImportsFallback?: boolean;
}): Promise<GraphExecutionTraceResult> {
  const maxDepth = Math.max(1, Math.min(input.maxDepth ?? DEFAULT_BFS_MAX_DEPTH, 5));
  const maxNodes = Math.max(1, Math.min(input.maxNodes ?? DEFAULT_BFS_MAX_NODES, 100));
  const maxEdges = Math.max(1, Math.min(input.maxEdges ?? DEFAULT_BFS_MAX_EDGES, 200));
  const includeImportsFallback = input.includeImportsFallback ?? true;

  const nodeMap = new Map<string, TracedGraphNode>();
  const pathByNodeId = new Map<string, string[]>();
  const frontier: string[] = [];
  const externalLeads = new Map<string, ExternalDependencyLead>();

  for (const seed of input.seedNodes) {
    if (!isFileInScope(seed.filePath, input.scope)) {
      externalLeads.set(seed.filePath, {
        filePath: seed.filePath,
        qualifiedName: seed.qualifiedName,
        reason: "outside-scope",
      });
      continue;
    }
    if (nodeMap.size >= maxNodes) break;
    if (!nodeMap.has(seed.id)) {
      nodeMap.set(seed.id, seed);
      pathByNodeId.set(seed.id, [seed.filePath]);
      frontier.push(seed.id);
    }
  }

  const relationships: RetrievedRelationship[] = [];
  const seenEdges = new Set<string>();
  let truncated = false;
  let currentFrontier = frontier;

  for (let depth = 0; depth < maxDepth && currentFrontier.length > 0; depth += 1) {
    if (relationships.length >= maxEdges || nodeMap.size >= maxNodes) {
      truncated = true;
      break;
    }

    const rawEdges = await input.db.graphEdge.findMany({
      where: {
        repositoryId: input.repositoryId,
        type: { in: ["CALLS", "REFERENCES", "IMPORTS", "DEPENDS_ON", "EXTENDS", "IMPLEMENTS"] },
        sourceNodeId: { in: currentFrontier },
      },
      select: {
        id: true,
        sourceNodeId: true,
        targetNodeId: true,
        type: true,
        metadata: true,
        sourceNode: {
          select: { id: true, name: true, qualifiedName: true, kind: true, filePath: true, startLine: true, endLine: true },
        },
        targetNode: {
          select: { id: true, name: true, qualifiedName: true, kind: true, filePath: true, startLine: true, endLine: true },
        },
      },
      orderBy: { id: "asc" },
      take: maxEdges + 1,
    });

    if (rawEdges.length > maxEdges) truncated = true;

    // Partition edges: execution edges first, dependency fallbacks second.
    const executionEdges: typeof rawEdges = [];
    const fallbackEdges: typeof rawEdges = [];
    const nodesWithExecution = new Set<string>();

    for (const edge of rawEdges.slice(0, maxEdges)) {
      if (EXECUTION_EDGE_TYPES.has(edge.type) || isComponentReferenceEdge(edge.type, edge.metadata)) {
        executionEdges.push(edge);
        nodesWithExecution.add(edge.sourceNodeId);
      } else if (FALLBACK_DEPENDENCY_EDGE_TYPES.has(edge.type)) {
        fallbackEdges.push(edge);
      }
    }

    const prioritized = [
      ...executionEdges.map((edge) => ({ edge, isExecution: true })),
      ...(includeImportsFallback
        ? fallbackEdges
            .filter((edge) => !nodesWithExecution.has(edge.sourceNodeId))
            .map((edge) => ({ edge, isExecution: false }))
        : []),
    ];

    const nextFrontier: string[] = [];
    for (const { edge, isExecution } of prioritized) {
      if (relationships.length >= maxEdges) {
        truncated = true;
        break;
      }
      const dedupeKey = `${edge.sourceNodeId}\0${edge.targetNodeId}\0${edge.type}`;
      if (seenEdges.has(dedupeKey)) continue;

      const sites = confirmedSites(edge.metadata);
      if (!sites.length) continue;

      if (!isFileInScope(edge.sourceNode.filePath, input.scope)) continue;

      if (!isFileInScope(edge.targetNode.filePath, input.scope)) {
        externalLeads.set(edge.targetNode.filePath, {
          filePath: edge.targetNode.filePath,
          qualifiedName: edge.targetNode.qualifiedName,
          reason: "outside-scope",
        });
        continue;
      }

      if (edge.targetNode.qualifiedName.startsWith("unresolved::")) {
        externalLeads.set(edge.targetNode.qualifiedName, {
          filePath: edge.targetNode.filePath,
          qualifiedName: edge.targetNode.qualifiedName,
          reason: "unresolved",
        });
        continue;
      }

      seenEdges.add(dedupeKey);
      for (const site of sites) {
        if (relationships.length >= maxEdges) {
          truncated = true;
          break;
        }
        relationships.push({
          source: edge.sourceNode.qualifiedName,
          target: edge.targetNode.qualifiedName,
          type: edge.type,
          targetFilePath: edge.targetNode.filePath,
          filePath: site.filePath,
          line: site.line,
          isExecutionEdge: isExecution,
          confidence: site.confidence,
        });
      }

      if (!nodeMap.has(edge.targetNode.id)) {
        if (nodeMap.size >= maxNodes) {
          truncated = true;
          continue;
        }
        nodeMap.set(edge.targetNode.id, edge.targetNode);
        const parentPath = pathByNodeId.get(edge.sourceNodeId) ?? [edge.sourceNode.filePath];
        const nextPath = parentPath.at(-1) === edge.targetNode.filePath
          ? parentPath
          : [...parentPath, edge.targetNode.filePath];
        pathByNodeId.set(edge.targetNode.id, nextPath);
        nextFrontier.push(edge.targetNode.id);
      }
    }

    currentFrontier = nextFrontier;
  }

  const orderedPaths = [...new Map(
    [...pathByNodeId.values()]
      .filter((p) => p.length > 0)
      .map((p) => [p.join("->"), p]),
  ).values()];

  return {
    visitedNodeIds: [...nodeMap.keys()],
    nodes: [...nodeMap.values()],
    relationships,
    orderedPaths,
    externalLeads: [...externalLeads.values()],
    truncated,
  };
}

function extractStoredModuleGraph(metadata: unknown): ComputedModuleGraph | null {
  if (!metadata || typeof metadata !== "object" || !("moduleGraph" in metadata)) return null;
  const raw = (metadata as { moduleGraph?: unknown }).moduleGraph;
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<ComputedModuleGraph>;
  if (!Array.isArray(candidate.nodes) || !Array.isArray(candidate.edges)) return null;
  return {
    nodes: candidate.nodes,
    edges: candidate.edges,
    edgeEvidence: candidate.edgeEvidence ?? {},
  };
}

/**
 * Deterministic repository architecture and entry-point discovery.
 * Reuses GraphSnapshot.metadata.moduleGraph and module-classifier.ts without duplicating classification logic.
 */
export async function discoverRepositoryArchitecture(input: {
  db: Prisma.TransactionClient;
  repositoryId: string;
  revisionId: string;
  commitSha: string;
  scope?: string | null;
  exclusionPatterns?: readonly string[];
  skipBuiltIns?: boolean;
}): Promise<RepositoryArchitectureSummary> {
  const graphCurrent = await isRepositoryGraphCurrent(input.db, input.repositoryId, input.revisionId, input.commitSha);
  const snapshot = await input.db.graphSnapshot.findUnique({
    where: { revisionId: input.revisionId },
    select: { metadata: true },
  });

  let moduleGraph = extractStoredModuleGraph(snapshot?.metadata);
  if (!moduleGraph && graphCurrent) {
    const [rawNodes, rawEdges] = await Promise.all([
      input.db.graphNode.findMany({
        where: { repositoryId: input.repositoryId },
        select: {
          externalKey: true, kind: true, name: true, qualifiedName: true, filePath: true,
          language: true, startLine: true, endLine: true, startColumn: true, endColumn: true,
          signature: true, contentHash: true, metadata: true,
        },
        take: 1500,
      }),
      input.db.graphEdge.findMany({
        where: { repositoryId: input.repositoryId },
        select: {
          type: true, metadata: true,
          sourceNode: { select: { externalKey: true } },
          targetNode: { select: { externalKey: true } },
        },
        take: 3000,
      }),
    ]);
    moduleGraph = buildModuleArchitectureGraph(
      rawNodes.map((n): ParsedGraphNode => ({
        ...n,
        metadata: (n.metadata as Record<string, unknown> | null) ?? null,
      })),
      rawEdges.map((e): ParsedGraphEdge => ({
        sourceExternalKey: e.sourceNode.externalKey,
        targetExternalKey: e.targetNode.externalKey,
        type: e.type,
        metadata: (e.metadata as Record<string, unknown> | null) ?? null,
      })),
    );
  }

  const normalizedScope = normalizeScopePrefix(input.scope);
  const modules = (moduleGraph?.nodes ?? []).filter((mod) =>
    !normalizedScope || isFileInScope(mod.path, normalizedScope) || (mod.path !== "." && normalizedScope.startsWith(`${mod.path}/`)),
  );
  const visibleIds = new Set(modules.map((m) => m.id));
  const moduleEdges = (moduleGraph?.edges ?? []).filter((edge) =>
    visibleIds.has(edge.from) && visibleIds.has(edge.to),
  );

  const scopeFilter = buildScopePrismaFilter(input.scope);
  const files = await input.db.repositoryFile.findMany({
    where: {
      repositoryId: input.repositoryId,
      commitSha: input.commitSha,
      ...(scopeFilter ?? {}),
    },
    select: { filePath: true, byteSize: true },
    orderBy: { filePath: "asc" },
    take: 500,
  });

  const ui: string[] = [];
  const api: string[] = [];
  const service: string[] = [];
  const data: string[] = [];

  for (const file of files) {
    if (isSecretLookingFilePath(file.filePath)) continue;
    if (isAiExcludedFile(file.filePath, file.byteSize, [...(input.exclusionPatterns ?? [])], input.skipBuiltIns ?? true)) continue;
    const layer = classifyFileLayer(file.filePath);
    if (layer === "UI" && ui.length < 15) ui.push(file.filePath);
    else if (layer === "API" && api.length < 15) api.push(file.filePath);
    else if (layer === "Service" && service.length < 15) service.push(file.filePath);
    else if (layer === "Data" && data.length < 15) data.push(file.filePath);
  }

  return {
    graphCurrent,
    modules,
    moduleEdges,
    entryPoints: { ui, api, service, data },
  };
}

/**
 * Targeted retrieval for specific file paths, symbol names, and line hints.
 * Prefers exact GraphNode boundaries when the graph is current; falls back to safe source scanning otherwise.
 */
export async function retrieveTargetedWindows(input: {
  db: Prisma.TransactionClient;
  repositoryId: string;
  revisionId: string;
  commitSha: string;
  targets: readonly TargetedRetrievalTarget[];
  scope: string | null;
  exclusionPatterns: readonly string[];
  skipBuiltIns: boolean;
  query?: InvestigationQuery;
  preferredPaths?: readonly string[];
}): Promise<{ windows: SourceWindow[]; skippedOutOfScope: string[] }> {
  if (!input.targets.length) return { windows: [], skippedOutOfScope: [] };

  const graphCurrent = await isRepositoryGraphCurrent(input.db, input.repositoryId, input.revisionId, input.commitSha);
  const skippedOutOfScope = new Set<string>();
  const resolvedTargets: Array<{ filePath?: string; symbolName?: string; lineHint?: number }> = [];

  for (const target of input.targets) {
    if (target.filePath) {
      if (!isFileInScope(target.filePath, input.scope)) {
        skippedOutOfScope.add(target.filePath);
        continue;
      }
      if (isSecretLookingFilePath(target.filePath)) continue;
    }
    resolvedTargets.push(target);
  }

  if (!resolvedTargets.length) return { windows: [], skippedOutOfScope: [...skippedOutOfScope] };

  const symbolNames = [...new Set(resolvedTargets.map((t) => t.symbolName).filter((s): s is string => Boolean(s?.trim())))];
  const scopeFilter = buildScopePrismaFilter(input.scope);

  const graphNodes = graphCurrent && symbolNames.length
    ? await input.db.graphNode.findMany({
        where: {
          repositoryId: input.repositoryId,
          kind: { notIn: ["FILE", "MODULE"] },
          name: { in: symbolNames },
          ...(scopeFilter ?? {}),
        },
        select: { name: true, kind: true, filePath: true, startLine: true, endLine: true },
        orderBy: [{ filePath: "asc" }, { startLine: "asc" }],
        take: 100,
      })
    : [];

  const targetFilePaths = new Set<string>();
  for (const t of resolvedTargets) {
    if (t.filePath) targetFilePaths.add(t.filePath);
  }
  for (const node of graphNodes) {
    if (isFileInScope(node.filePath, input.scope) && !isSecretLookingFilePath(node.filePath)) {
      targetFilePaths.add(node.filePath);
    }
  }

  // Fallback: if symbolName has no filePath and no graphNodes, search RepositoryFile content within scope & commitSha.
  const unresolvedSymbols = resolvedTargets
    .filter((t) => !t.filePath && t.symbolName && !graphNodes.some((n) => n.name === t.symbolName))
    .map((t) => t.symbolName!);

  const [explicitFiles, symbolSearchFiles] = await Promise.all([
    targetFilePaths.size
      ? input.db.repositoryFile.findMany({
          where: {
            repositoryId: input.repositoryId,
            commitSha: input.commitSha,
            filePath: { in: [...targetFilePaths] },
          },
          select: { filePath: true, commitSha: true, content: true, byteSize: true },
        })
      : [],
    unresolvedSymbols.length
      ? input.db.repositoryFile.findMany({
          where: {
            repositoryId: input.repositoryId,
            commitSha: input.commitSha,
            ...combineScopeAndOr(
              scopeFilter,
              unresolvedSymbols.map((sym) => ({ content: { contains: sym } })),
            ),
          },
          select: { filePath: true, commitSha: true, content: true, byteSize: true },
          orderBy: { filePath: "asc" },
          take: 25,
        })
      : [],
  ]);

  const fileMap = new Map(
    [...explicitFiles, ...symbolSearchFiles]
      .filter((file) =>
        isFileInScope(file.filePath, input.scope)
        && !isSecretLookingFilePath(file.filePath)
        && !isAiExcludedFile(file.filePath, file.byteSize, [...input.exclusionPatterns], input.skipBuiltIns),
      )
      .map((file) => [file.filePath, file]),
  );

  const windows: SourceWindow[] = [];
  const seenRanges = new Set<string>();

  const pushSlices = (
    file: { filePath: string; commitSha: string; content: string },
    startLine: number,
    endLine: number,
    anchorName?: string,
    reason = "targeted retrieval",
  ) => {
    const lines = file.content.split(/\r?\n/);
    const slices = expandSourceWindowsForRange(
      lines,
      startLine,
      endLine,
      MAX_SOURCE_WINDOW_LINES,
      DEFAULT_WINDOW_OVERLAP_LINES,
    );
    for (const slice of slices) {
      const key = `${file.filePath}:${slice.startLine}:${slice.endLine}`;
      if (seenRanges.has(key)) continue;
      seenRanges.add(key);
      windows.push({
        filePath: file.filePath,
        commitSha: file.commitSha,
        startLine: slice.startLine,
        endLine: slice.endLine,
        lines: slice.lines,
        ranking: {
          score: 10,
          reasons: [reason],
          anchorLine: startLine,
          anchorName,
          preferred: true,
        },
      });
    }
  };

  for (const target of resolvedTargets) {
    if (target.symbolName) {
      const matchingNodes = graphNodes.filter(
        (n) => n.name === target.symbolName && (!target.filePath || n.filePath === target.filePath),
      );
      if (matchingNodes.length) {
        const preferredSet = new Set(input.preferredPaths ?? []);
        const rankedNodes = rankAmbiguousNodes(matchingNodes, input.query).sort((a, b) => {
          const aPref = preferredSet.has(a.filePath) ? 1 : 0;
          const bPref = preferredSet.has(b.filePath) ? 1 : 0;
          return bPref - aPref;
        });
        const selectedNodes = target.filePath ? rankedNodes : rankedNodes.slice(0, 3);
        for (const node of selectedNodes) {
          const file = fileMap.get(node.filePath);
          if (!file || node.startLine === null) continue;
          const fileLines = file.content.split(/\r?\n/);
          const start = Math.max(1, node.startLine - 2);
          const end = Math.min(fileLines.length, (node.endLine ?? node.startLine + 30) + 2);
          pushSlices(file, start, end, node.name, "targeted graph symbol");
        }
        continue;
      }
    }

    const candidateFiles = target.filePath
      ? (fileMap.has(target.filePath) ? [fileMap.get(target.filePath)!] : [])
      : [...fileMap.values()];

    for (const file of candidateFiles) {
      const lines = file.content.split(/\r?\n/);
      if (target.lineHint && target.lineHint >= 1 && target.lineHint <= lines.length) {
        pushSlices(
          file,
          Math.max(1, target.lineHint - 10),
          Math.min(lines.length, target.lineHint + 49),
          target.symbolName,
          "targeted line hint",
        );
      } else if (target.symbolName) {
        const escaped = target.symbolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const symbolRe = new RegExp(`(^|[^\\w$])${escaped}(?=$|[^\\w$])`);
        const matchIndex = lines.findIndex((line) => symbolRe.test(line));
        if (matchIndex >= 0) {
          const matchLine = matchIndex + 1;
          pushSlices(
            file,
            Math.max(1, matchLine - 4),
            Math.min(lines.length, matchLine + 55),
            target.symbolName,
            "targeted symbol scan",
          );
        }
      } else {
        pushSlices(file, 1, Math.min(lines.length, MAX_SOURCE_WINDOW_LINES), undefined, "targeted file");
      }
    }
  }

  return { windows, skippedOutOfScope: [...skippedOutOfScope] };
}

export async function retrieveInvestigationSources(input: {
  db: Prisma.TransactionClient;
  repositoryId: string;
  revisionId: string;
  commitSha: string;
  terms: readonly string[];
  preferredPaths: readonly string[];
  scope: string | null;
  exclusionPatterns: readonly string[];
  skipBuiltIns: boolean;
  query?: InvestigationQuery;
}): Promise<{
  windows: SourceWindow[];
  relationships: RetrievedRelationship[];
  diagnostics?: {
    candidateCount: number;
    decisions: RetrievalDecision[];
    externalLeads?: readonly ExternalDependencyLead[];
    orderedPaths?: readonly (readonly string[])[];
  };
}> {
  const { db, repositoryId, commitSha, terms } = input;
  const searchTerms = input.query?.searchTerms ?? terms;
  const graphCurrent = await isRepositoryGraphCurrent(db, repositoryId, input.revisionId, commitSha);
  const scopeFilter = buildScopePrismaFilter(input.scope);

  const rawNodes = graphCurrent && terms.length ? await db.graphNode.findMany({
    where: {
      repositoryId,
      kind: { notIn: ["FILE", "MODULE"] },
      ...combineScopeAndOr(
        scopeFilter,
        searchTerms.flatMap((term) => [
          { name: { contains: term, mode: "insensitive" as const } },
          { filePath: { contains: term, mode: "insensitive" as const } },
        ]),
      ),
    },
    select: { id: true, name: true, qualifiedName: true, kind: true, filePath: true, startLine: true, endLine: true },
    orderBy: [{ filePath: "asc" }, { startLine: "asc" }],
    take: 100,
  }) : [];

  const seedNodes = rankAmbiguousNodes(
    rawNodes.filter((n) => isFileInScope(n.filePath, input.scope) && !isSecretLookingFilePath(n.filePath)),
    input.query,
  ).slice(0, 25);

  const traced = seedNodes.length
    ? await traceGraphExecutionPaths({
        db,
        repositoryId,
        seedNodes,
        scope: input.scope,
      })
    : { visitedNodeIds: [], nodes: [], relationships: [], orderedPaths: [], externalLeads: [], truncated: false };

  const relationships = traced.relationships;
  const paths = [...new Set([
    ...traced.nodes.map((node) => node.filePath),
    ...relationships.flatMap((edge) => [edge.filePath, ...(edge.targetFilePath ? [edge.targetFilePath] : [])]),
    ...input.preferredPaths,
  ])].filter((filePath) => isFileInScope(filePath, input.scope) && !isSecretLookingFilePath(filePath));

  if (!terms.length && !paths.length) return { windows: [], relationships: [] };

  const selection = { filePath: true, commitSha: true, content: true, byteSize: true } as const;
  const intentPaths = [
    ...(input.query?.configuration ? ["config", "settings", "setup", "env"] : []),
    ...(input.query?.dependency ? ["package.json", "pyproject.toml", "requirements", "cargo.toml", "go.mod", "gemfile", "pom.xml", "build.gradle"] : []),
    ...(input.query?.startup ? ["package.json", "server", "main", "index", "app", "bootstrap", "instrumentation"] : []),
    ...(input.query?.authentication ? ["auth", "session", "login", "middleware", "proxy"] : []),
    ...(input.query?.database ? ["prisma", "db", "database", "schema"] : []),
    ...(input.query?.apiFlow ? ["route", "api", "handler", "middleware", "service"] : []),
  ];

  const [graphFiles, textFiles, intentFiles] = await Promise.all([
    paths.length ? db.repositoryFile.findMany({
      where: { repositoryId, commitSha, filePath: { in: paths } }, select: selection,
    }) : [],
    searchTerms.length ? db.repositoryFile.findMany({
      where: {
        repositoryId, commitSha,
        ...combineScopeAndOr(
          scopeFilter,
          searchTerms.flatMap((term) => [
            { filePath: { contains: term, mode: "insensitive" as const } },
            { content: { contains: term, mode: "insensitive" as const } },
          ]),
        ),
      },
      select: selection, orderBy: { filePath: "asc" }, take: 400,
    }) : [],
    intentPaths.length ? db.repositoryFile.findMany({
      where: {
        repositoryId, commitSha,
        ...combineScopeAndOr(
          scopeFilter,
          intentPaths.map((term) => ({ filePath: { contains: term, mode: "insensitive" as const } })),
        ),
      },
      select: selection, orderBy: { filePath: "asc" }, take: 100,
    }) : [],
  ]);

  const initialFiles = [...graphFiles, ...textFiles, ...intentFiles];
  // Bridge missing HTTP/API edges: discover in-scope API route files referenced by fetch("/api/...") in initial files.
  const allRouteHints = [...new Set(initialFiles.flatMap((f) => extractApiRouteHints(f.content)))]
    .filter((p) => isFileInScope(p, input.scope) && !isSecretLookingFilePath(p));
  const missingRouteHints = allRouteHints.filter((p) => !initialFiles.some((f) => f.filePath === p));
  const routeFiles = missingRouteHints.length
    ? await db.repositoryFile.findMany({
        where: { repositoryId, commitSha, filePath: { in: missingRouteHints } },
        select: selection,
      })
    : [];

  const files = [...new Map([...initialFiles, ...routeFiles].map((file) => [file.filePath, file])).values()]
    .filter((file) => isFileInScope(file.filePath, input.scope) && !isSecretLookingFilePath(file.filePath));
  const eligible = files.filter((file) => !isAiExcludedFile(
    file.filePath, file.byteSize, [...input.exclusionPatterns], input.skipBuiltIns,
  ));

  const seedNodeIds = new Set(seedNodes.map((n) => n.id));
  const roleByTargetFile = new Map<string, GraphAnchorRole>();
  for (const rel of relationships) {
    if (!rel.targetFilePath) continue;
    const role: GraphAnchorRole = rel.type === "CALLS"
      ? "execution"
      : rel.type === "REFERENCES" && rel.isExecutionEdge
        ? "component"
        : "import-fallback";
    const existing = roleByTargetFile.get(rel.targetFilePath);
    if (!existing || role === "execution" || (role === "component" && existing === "import-fallback")) {
      roleByTargetFile.set(rel.targetFilePath, role);
    }
  }

  const routeHintSet = new Set(allRouteHints);
  const anchors: SourceAnchor[] = [
    ...traced.nodes.map((node) => ({
      ...node,
      graphRole: (seedNodeIds.has(node.id)
        ? "entry"
        : (roleByTargetFile.get(node.filePath) ?? "execution")) as GraphAnchorRole,
    })),
    ...relationships.map((edge) => ({
      filePath: edge.filePath,
      name: edge.source,
      startLine: edge.line,
      endLine: edge.line,
      graphRole: (edge.type === "CALLS"
        ? "execution"
        : edge.isExecutionEdge
          ? "component"
          : "import-fallback") as GraphAnchorRole,
    })),
    ...eligible
      .filter((file) => routeHintSet.has(file.filePath))
      .map((file) => ({
        filePath: file.filePath,
        name: "routeHandler",
        startLine: 1,
        endLine: 60,
        graphRole: "entry" as GraphAnchorRole,
      })),
  ];
  const { windows, decisions } = rankSourceWindows(eligible, terms, anchors, input.preferredPaths, input.query);
  const available: RetrievedRelationship[] = relationships.filter((edge) =>
    windows.some((window) => window.filePath === edge.filePath
      && window.startLine <= edge.line && window.endLine >= edge.line)
    && (!edge.targetFilePath || windows.some((window) => window.filePath === edge.targetFilePath)),
  );
  return {
    windows,
    relationships: available,
    diagnostics: {
      candidateCount: eligible.length,
      decisions,
      externalLeads: traced.externalLeads,
      orderedPaths: traced.orderedPaths,
    },
  };
}

export function matchesRetrievedRelationship(
  candidate: InvestigationRelationship,
  filePath: string,
  startLine: number,
  endLine: number,
  relationships: readonly RetrievedRelationship[],
): boolean {
  return relationships.some((edge) => edge.source === candidate.source
    && edge.target === candidate.target && edge.type === candidate.type
    && edge.filePath === filePath && edge.line >= startLine && edge.line <= endLine);
}
