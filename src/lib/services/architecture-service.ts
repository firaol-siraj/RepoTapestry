import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import {
  buildModuleArchitectureGraph,
  type ComputedModuleGraph,
} from "@/lib/architecture/module-classifier";
import type {
  ArchitectureEdgeDetailResponse,
  ArchitectureGraphEdge,
  ArchitectureGraphNode,
  ArchitectureGraphResponse,
  ArchitectureLayer,
  ArchitectureModuleDetailResponse,
  ArchitecturePathResponse,
  ArchitectureRevisionOption,
  ArchitectureSnippetLine,
} from "@/lib/architecture/types";
import { ServiceError } from "@/lib/services/errors";
import {
  canUserReadRepository,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import { requireWorkspaceMembership } from "@/lib/services/workspace-service";

const DEFAULT_SYMBOLS_LIMIT = 40;
const SNIPPET_RADIUS = 2;

export const architectureQuerySchema = z.object({
  ref: z.string().trim().optional(),
  depth: z.enum(["modules", "symbols"]).default("modules"),
  layers: z
    .array(z.enum(["UI", "API", "Service", "Data", "Unassigned"]))
    .default(["UI", "API", "Service", "Data", "Unassigned"]),
  focus: z.string().trim().optional(),
  q: z.string().trim().max(160).optional(),
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(DEFAULT_SYMBOLS_LIMIT),
});

const SYMBOL_LAYERS = ["UI", "API", "Service", "Data", "Unassigned"] as const;
const symbolPosition = z.string().min(1).max(128).optional();
const symbolCursorSchema = z.object({
  revisionId: z.string().min(1),
  positions: z.object({
    UI: symbolPosition, API: symbolPosition, Service: symbolPosition,
    Data: symbolPosition, Unassigned: symbolPosition,
  }),
  nextLayer: z.number().int().min(0).max(SYMBOL_LAYERS.length - 1),
  offset: z.number().int().min(0),
});

function readSymbolCursor(cursor: string | undefined, revisionId: string): z.infer<typeof symbolCursorSchema> {
  if (!cursor) return { revisionId, positions: {}, nextLayer: 0, offset: 0 };
  try {
    const parsed = symbolCursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    if (parsed.revisionId !== revisionId) {
      throw new ServiceError("CONFLICT", 409, "The indexed revision changed. Restart symbol search.");
    }
    return parsed;
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError("BAD_REQUEST", 400, "Invalid symbol cursor.");
  }
}

function moduleContainsPath(modulePath: string, filePath: string): boolean {
  return modulePath === "." || filePath.startsWith(`${modulePath}/`);
}

function modulePathFilter(path: string): Prisma.GraphNodeWhereInput {
  return path === "." ? {} : { filePath: { startsWith: `${path}/` } };
}

// Match the same most-specific module in the database and in the response.
function symbolLayerFilter(
  modules: readonly ArchitectureGraphNode[],
  layers: readonly ArchitectureLayer[],
): Prisma.GraphNodeWhereInput {
  if (new Set(layers).size === 5) return {};
  const alternatives: Prisma.GraphNodeWhereInput[] = [];
  for (const mod of modules) {
    if (!layers.includes(mod.layer)) continue;
    const children = modules.filter((other) =>
      other.path !== mod.path && (mod.path === "." || other.path.startsWith(`${mod.path}/`)),
    );
    alternatives.push({
      ...modulePathFilter(mod.path),
      ...(children.length ? { NOT: { OR: children.map((child) => modulePathFilter(child.path)) } } : {}),
    });
  }
  if (layers.includes("Unassigned") && !modules.some((mod) => mod.path === ".")) {
    alternatives.push(modules.length ? { NOT: { OR: modules.map((mod) => modulePathFilter(mod.path)) } } : {});
  }
  return alternatives.length ? { OR: alternatives } : { id: { in: [] } };
}

export const pathQuerySchema = z.object({
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
  ref: z.string().trim().optional(),
});

export interface ArchitectureCompareResult {
  readonly status: "READY" | "NOT_INDEXED";
  readonly base: { readonly sha: string; readonly branch: string | null; readonly committedAt: string | null };
  readonly head: { readonly sha: string; readonly branch: string | null; readonly committedAt: string | null };
  readonly modules: readonly {
    readonly id: string;
    readonly name: string;
    readonly path: string;
    readonly before: ArchitectureGraphNode | null;
    readonly after: ArchitectureGraphNode | null;
    readonly change: "ADDED" | "REMOVED" | "CHANGED" | "UNCHANGED";
  }[];
  readonly dependencies: readonly {
    readonly id: string;
    readonly from: string;
    readonly to: string;
    readonly type: string;
    readonly change: "ADDED" | "REMOVED" | "UNCHANGED";
  }[];
}

export interface ArchitectureServiceDeps extends RepositoryAccessDeps {
  readonly db?: typeof prisma;
}

async function loadAuthorizedRepository(
  actorUserId: string,
  repositoryId: string,
  deps: ArchitectureServiceDeps = {},
) {
  const db = deps.db ?? prisma;
  const repo = await db.repository.findUnique({
    where: { id: repositoryId },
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
    },
  });

  if (!repo) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  try {
    await requireWorkspaceMembership(db, actorUserId, repo.workspaceId);
  } catch {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const access = await canUserReadRepository(actorUserId, repo, deps);
  if (!access.allowed) {
    if (access.revoked) {
      throw new ServiceError("UNAUTHORIZED", 401, "GitHub access revoked, reconnect");
    }
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  return repo;
}

function extractStoredModuleGraph(metadata: unknown): ComputedModuleGraph | null {
  if (!metadata || typeof metadata !== "object" || !("moduleGraph" in metadata)) {
    return null;
  }
  const raw = (metadata as { moduleGraph?: unknown }).moduleGraph;
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<ComputedModuleGraph>;
  if (!Array.isArray(candidate.nodes) || !Array.isArray(candidate.edges)) {
    return null;
  }
  return {
    nodes: candidate.nodes,
    edges: candidate.edges,
    edgeEvidence: candidate.edgeEvidence ?? {},
  };
}

async function resolveModuleGraph(
  repositoryId: string,
  revisionId: string | null,
  db: typeof prisma,
): Promise<ComputedModuleGraph> {
  if (revisionId) {
    const snapshot = await db.graphSnapshot.findUnique({
      where: { revisionId },
      select: { metadata: true },
    });
    const stored = extractStoredModuleGraph(snapshot?.metadata);
    if (stored) return stored;
  }

  // Fallback for revisions indexed before moduleGraph persistence
  const [nodes, edges] = await Promise.all([
    db.graphNode.findMany({
      where: { repositoryId },
      select: {
        externalKey: true,
        kind: true,
        name: true,
        qualifiedName: true,
        filePath: true,
        language: true,
        startLine: true,
        endLine: true,
        startColumn: true,
        endColumn: true,
        signature: true,
        contentHash: true,
        metadata: true,
      },
    }),
    db.graphEdge.findMany({
      where: { repositoryId },
      select: {
        type: true,
        metadata: true,
        sourceNode: { select: { externalKey: true } },
        targetNode: { select: { externalKey: true } },
      },
    }),
  ]);

  return buildModuleArchitectureGraph(
    nodes.map((n) => ({
      ...n,
      metadata: (n.metadata as Record<string, unknown> | null) ?? null,
    })),
    edges.map((e) => ({
      sourceExternalKey: e.sourceNode.externalKey,
      targetExternalKey: e.targetNode.externalKey,
      type: e.type,
      metadata: (e.metadata as Record<string, unknown> | null) ?? null,
    })),
  );
}

async function resolveRevision(
  repositoryId: string,
  ref: string | undefined,
  currentRevisionId: string | null,
  db: typeof prisma,
) {
  if (!ref) {
    return currentRevisionId
      ? db.repositoryRevision.findUnique({ where: { id: currentRevisionId } })
      : null;
  }
  return db.repositoryRevision.findFirst({
    where: {
      repositoryId,
      OR: [{ commitSha: ref }, { branch: ref }, { id: ref }],
    },
    orderBy: { createdAt: "desc" },
  });
}

async function loadSnippetFromRepositoryFile(
  repositoryId: string,
  filePath: string,
  line: number | null,
  db: typeof prisma,
): Promise<{ snippet: ArchitectureSnippetLine[]; unavailableReason?: string }> {
  if (line === null) {
    return {
      snippet: [],
      unavailableReason: "Evidence location unavailable. Re-index to see source evidence.",
    };
  }

  const file = await db.repositoryFile.findUnique({
    where: { repositoryId_filePath: { repositoryId, filePath } },
    select: { content: true },
  });

  if (!file) {
    return {
      snippet: [],
      unavailableReason: "Source not indexed",
    };
  }

  const lines = file.content.split(/\r?\n/);
  const start = Math.max(1, line - SNIPPET_RADIUS);
  const end = Math.min(lines.length, line + SNIPPET_RADIUS);
  const snippet: ArchitectureSnippetLine[] = [];
  for (let n = start; n <= end; n++) {
    snippet.push({
      n,
      text: lines[n - 1] ?? "",
      active: n === line,
    });
  }
  return { snippet };
}

export async function getArchitectureGraphForUser(
  actorUserId: string,
  repositoryId: string,
  rawQuery: unknown,
  deps: ArchitectureServiceDeps = {},
): Promise<ArchitectureGraphResponse> {
  const query = architectureQuerySchema.parse(rawQuery);
  const db = deps.db ?? prisma;
  const repo = await loadAuthorizedRepository(actorUserId, repositoryId, deps);
  const revision = await resolveRevision(repositoryId, query.ref, repo.currentRevisionId, db);

  if (query.depth === "symbols") {
    if (!revision) {
      throw new ServiceError("NOT_FOUND", 404, "Indexed revision not found.");
    }
    if (revision.id !== repo.currentRevisionId ||
      (repo.contentCommitSha && repo.contentCommitSha !== revision.commitSha)) {
      throw new ServiceError("CONFLICT", 409, "Symbols are available only for the current indexed revision.");
    }

    const computed = await resolveModuleGraph(repositoryId, revision.id, db);
    const cursor = readSymbolCursor(query.cursor, revision.id);
    const focusModule = query.focus
      ? computed.nodes.find((n) => n.id === query.focus || n.name === query.focus || n.path === query.focus)
      : undefined;
    const neighborIds = new Set<string>();
    if (focusModule) {
      neighborIds.add(focusModule.id);
      for (const edge of computed.edges) {
        if (edge.from === focusModule.id) neighborIds.add(edge.to);
        if (edge.to === focusModule.id) neighborIds.add(edge.from);
      }
    }
    const scopeModules = computed.nodes.filter((n) => neighborIds.has(n.id));
    const sortedModules = [...computed.nodes].sort((a, b) => b.path.length - a.path.length);
    const filters: Prisma.GraphNodeWhereInput[] = [
      { repositoryId, kind: { notIn: ["FILE", "MODULE"] } },
      symbolLayerFilter(computed.nodes, query.layers),
    ];
    if (query.q) {
      filters.push({ name: { contains: query.q, mode: "insensitive" } });
    } else if (scopeModules.length) {
      filters.push({ OR: scopeModules.map((mod) => modulePathFilter(mod.path)) });
    }
    const baseWhere: Prisma.GraphNodeWhereInput = { AND: filters };
    const layers = SYMBOL_LAYERS.filter((layer) => query.layers.includes(layer));
    const [totalSymbols, batches] = await Promise.all([
      db.graphNode.count({ where: baseWhere }),
      Promise.all(layers.map(async (layer) => {
        const afterId = cursor.positions[layer];
        const rows = await db.graphNode.findMany({
          where: { AND: [
            baseWhere,
            symbolLayerFilter(computed.nodes, [layer]),
            ...(afterId ? [{ id: { gt: afterId } }] : []),
          ] },
          select: { id: true, name: true, filePath: true, kind: true, startLine: true },
          orderBy: { id: "asc" },
          take: query.limit + 1,
        });
        return { layer, rows, consumed: 0 };
      })),
    ]);
    // Rotate through the layers so insertion order cannot fill a page with
    // symbols from a single layer while other layers have matches.
    const positions = { ...cursor.positions };
    let nextLayer = cursor.nextLayer;
    const page: (typeof batches)[number]["rows"][number][] = [];
    while (page.length < query.limit) {
      let found = false;
      for (let step = 0; step < SYMBOL_LAYERS.length; step++) {
        const index = (nextLayer + step) % SYMBOL_LAYERS.length;
        const batch = batches.find((entry) => entry.layer === SYMBOL_LAYERS[index]);
        const row = batch?.rows[batch.consumed];
        if (!batch || !row) continue;
        page.push(row);
        batch.consumed++;
        positions[batch.layer] = row.id;
        nextLayer = (index + 1) % SYMBOL_LAYERS.length;
        found = true;
        break;
      }
      if (!found) break;
    }
    const hasMore = batches.some((batch) => batch.consumed < batch.rows.length);
    const symbolNodes: ArchitectureGraphNode[] = page.map((sym) => {
      const layer = sortedModules.find((mod) => moduleContainsPath(mod.path, sym.filePath))?.layer ?? "Unassigned";
      return {
        id: sym.id,
        name: sym.name,
        layer,
        bandLayer: layer === "Unassigned" ? "Data" : layer,
        fileCount: 1,
        path: sym.filePath,
        kind: sym.kind,
        startLine: sym.startLine,
        truncated: totalSymbols > page.length,
      };
    });

    const ids = symbolNodes.map((node) => node.id);
    const edgeWhere: Prisma.GraphEdgeWhereInput = {
      repositoryId,
      sourceNodeId: { in: ids },
      targetNodeId: { in: ids },
      type: { not: "CONTAINS" },
    };
    // Count relationships across the full matching graph, including those
    // omitted by node pagination. Only return edges whose endpoints are on this page.
    const [edgeCount, symbolEdgesRaw] = await Promise.all([
      totalSymbols ? db.graphEdge.count({
        where: {
          repositoryId,
          type: { not: "CONTAINS" },
          sourceNode: { is: baseWhere },
          targetNode: { is: baseWhere },
        },
      }) : Promise.resolve(0),
      ids.length ? db.graphEdge.findMany({
        where: edgeWhere,
        select: { id: true, sourceNodeId: true, targetNodeId: true, type: true },
        orderBy: { id: "asc" },
        take: 200,
      }) : Promise.resolve([]),
    ]);
    const symbolEdges: ArchitectureGraphEdge[] = symbolEdgesRaw.map((e) => ({
      id: e.id,
      from: e.sourceNodeId,
      to: e.targetNodeId,
      type: e.type,
      confidence: "verified",
      count: 1,
    }));
    const edgesTruncated = edgeCount > symbolEdges.length;

    // Graph nodes are stored for the current revision only. Reject a page if
    // indexing replaced that revision while the graph was being read.
    const current = await db.repository.findUnique({
      where: { id: repositoryId },
      select: { currentRevisionId: true, contentCommitSha: true },
    });
    if (!current || current.currentRevisionId !== revision.id ||
      (current.contentCommitSha && current.contentCommitSha !== revision.commitSha)) {
      throw new ServiceError("CONFLICT", 409, "The indexed revision changed. Restart symbol search.");
    }

    return {
      repositoryId: repo.id,
      workspaceId: repo.workspaceId,
      repo: repo.fullName,
      ref: revision.branch ?? repo.defaultBranch,
      commit: revision.commitSha,
      indexedAt: revision.indexedAt?.toISOString() ?? repo.lastIndexedAt?.toISOString() ?? null,
      indexingStatus: repo.indexingStatus,
      contentIndexed: Boolean(repo.contentIndexedAt),
      stale: null,
      depth: "symbols",
      layers: ["UI", "API", "Service", "Data"],
      nodes: symbolNodes,
      edges: symbolEdges,
      totals: { nodes: totalSymbols, edges: edgeCount },
      truncated: totalSymbols > symbolNodes.length || edgesTruncated,
      symbolPagination: {
        offset: cursor.offset,
        nextCursor: hasMore && page.length
          ? Buffer.from(JSON.stringify({
            revisionId: revision.id, positions, nextLayer, offset: cursor.offset + page.length,
          })).toString("base64url")
          : null,
        edgesTruncated,
      },
    };
  }

  const computed = await resolveModuleGraph(repositoryId, revision?.id ?? null, db);
  const layerSet = new Set<ArchitectureLayer>(query.layers);
  const filteredNodes = computed.nodes.filter((n) => layerSet.has(n.layer));
  const nodeIds = new Set(filteredNodes.map((n) => n.id));
  const filteredEdges = computed.edges.filter(
    (e) => nodeIds.has(e.from) && nodeIds.has(e.to),
  );

  return {
    repositoryId: repo.id,
    workspaceId: repo.workspaceId,
    repo: repo.fullName,
    ref: revision?.branch ?? repo.defaultBranch,
    commit: revision?.commitSha ?? null,
    indexedAt: revision?.indexedAt?.toISOString() ?? repo.lastIndexedAt?.toISOString() ?? null,
    indexingStatus: repo.indexingStatus,
    contentIndexed: Boolean(repo.contentIndexedAt),
    stale: null,
    depth: "modules",
    layers: ["UI", "API", "Service", "Data"],
    nodes: filteredNodes,
    edges: filteredEdges,
    totals: { nodes: computed.nodes.length, edges: computed.edges.length },
    truncated: false,
  };
}

export async function getArchitectureModuleDetailForUser(
  actorUserId: string,
  repositoryId: string,
  moduleId: string,
  ref: string | undefined,
  deps: ArchitectureServiceDeps = {},
): Promise<ArchitectureModuleDetailResponse> {
  const db = deps.db ?? prisma;
  const repo = await loadAuthorizedRepository(actorUserId, repositoryId, deps);
  const revision = await resolveRevision(repositoryId, ref, repo.currentRevisionId, db);
  const computed = await resolveModuleGraph(repositoryId, revision?.id ?? null, db);

  const mod = computed.nodes.find((n) => n.id === moduleId);
  if (!mod) {
    throw new ServiceError("NOT_FOUND", 404, "Module not found.");
  }

  const nodeMap = new Map(computed.nodes.map((n) => [n.id, n]));
  const usedBy = computed.edges
    .filter((e) => e.to === mod.id)
    .map((e) => ({ id: e.from, name: nodeMap.get(e.from)?.name ?? e.from }));
  const dependsOn = computed.edges
    .filter((e) => e.from === mod.id)
    .map((e) => ({
      id: e.to,
      name: nodeMap.get(e.to)?.name ?? e.to,
      confidence: e.confidence,
    }));

  const firstEdge = computed.edges.find((e) => e.from === mod.id || e.to === mod.id);
  const firstEvidence = firstEdge ? computed.edgeEvidence[firstEdge.id]?.[0] : undefined;

  const snippetResult = firstEvidence
    ? await loadSnippetFromRepositoryFile(repositoryId, firstEvidence.path, firstEvidence.line, db)
    : {
        snippet: [],
        unavailableReason: "Evidence location unavailable. Re-index to see source evidence.",
      };

  return {
    id: mod.id,
    name: mod.name,
    layer: mod.layer,
    summary: `${mod.fileCount} ${mod.fileCount === 1 ? "file" : "files"} · ${mod.layer} layer`,
    fileCount: mod.fileCount,
    path: mod.path,
    usedBy,
    dependsOn,
    evidence: {
      path: firstEvidence?.path ?? null,
      line: firstEvidence?.line ?? null,
      snippet: snippetResult.snippet,
      unavailableReason: snippetResult.unavailableReason,
    },
  };
}

export async function getArchitectureEdgeDetailForUser(
  actorUserId: string,
  repositoryId: string,
  edgeId: string,
  ref: string | undefined,
  deps: ArchitectureServiceDeps = {},
): Promise<ArchitectureEdgeDetailResponse> {
  const db = deps.db ?? prisma;
  const repo = await loadAuthorizedRepository(actorUserId, repositoryId, deps);
  const revision = await resolveRevision(repositoryId, ref, repo.currentRevisionId, db);
  const computed = await resolveModuleGraph(repositoryId, revision?.id ?? null, db);

  const edge = computed.edges.find((e) => e.id === edgeId);
  if (!edge) {
    throw new ServiceError("NOT_FOUND", 404, "Relationship not found.");
  }

  const nodeMap = new Map(computed.nodes.map((n) => [n.id, n]));
  const rawEvidence = computed.edgeEvidence[edge.id] ?? [];

  const evidence = await Promise.all(
    rawEvidence.slice(0, 5).map(async (ev) => {
      const snippetResult = await loadSnippetFromRepositoryFile(
        repositoryId,
        ev.path,
        ev.line,
        db,
      );
      return {
        path: ev.path,
        startLine: ev.line,
        endLine: ev.line,
        snippet: snippetResult.snippet,
        unavailableReason: snippetResult.unavailableReason,
      };
    }),
  );

  return {
    id: edge.id,
    from: { id: edge.from, name: nodeMap.get(edge.from)?.name ?? edge.from },
    to: { id: edge.to, name: nodeMap.get(edge.to)?.name ?? edge.to },
    type: edge.type,
    confidence: edge.confidence,
    count: edge.count,
    evidence,
  };
}

export async function getArchitecturePathForUser(
  actorUserId: string,
  repositoryId: string,
  rawQuery: unknown,
  deps: ArchitectureServiceDeps = {},
): Promise<ArchitecturePathResponse | null> {
  const query = pathQuerySchema.parse(rawQuery);
  const db = deps.db ?? prisma;
  const repo = await loadAuthorizedRepository(actorUserId, repositoryId, deps);
  const revision = await resolveRevision(repositoryId, query.ref, repo.currentRevisionId, db);
  const computed = await resolveModuleGraph(repositoryId, revision?.id ?? null, db);

  if (query.from === query.to) {
    return { from: query.from, to: query.to, nodeIds: [query.from], edgeIds: [], hops: 0 };
  }

  const queue: Array<{ nodeId: string; nodeIds: string[]; edgeIds: string[] }> = [
    { nodeId: query.from, nodeIds: [query.from], edgeIds: [] },
  ];
  const visited = new Set<string>([query.from]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of computed.edges) {
      if (edge.from !== current.nodeId || visited.has(edge.to)) continue;
      const nextNodes = [...current.nodeIds, edge.to];
      const nextEdges = [...current.edgeIds, edge.id];
      if (edge.to === query.to) {
        return {
          from: query.from,
          to: query.to,
          nodeIds: nextNodes,
          edgeIds: nextEdges,
          hops: nextEdges.length,
        };
      }
      visited.add(edge.to);
      queue.push({ nodeId: edge.to, nodeIds: nextNodes, edgeIds: nextEdges });
    }
  }

  return null;
}

export async function listArchitectureRevisionsForUser(
  actorUserId: string,
  repositoryId: string,
  deps: ArchitectureServiceDeps = {},
): Promise<ArchitectureRevisionOption[]> {
  const db = deps.db ?? prisma;
  await loadAuthorizedRepository(actorUserId, repositoryId, deps);
  const revisions = await db.repositoryRevision.findMany({
    where: { repositoryId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      commitSha: true,
      branch: true,
      indexingStatus: true,
      indexedAt: true,
    },
    take: 30,
  });

  return revisions.map((r) => ({
    id: r.id,
    commitSha: r.commitSha,
    branch: r.branch,
    indexingStatus: r.indexingStatus,
    indexedAt: r.indexedAt?.toISOString() ?? null,
  }));
}

export async function getArchitectureCompareForUser(
  actorUserId: string,
  repositoryId: string,
  baseSha: string,
  headSha: string,
  deps: ArchitectureServiceDeps = {},
): Promise<ArchitectureCompareResult> {
  const db = deps.db ?? prisma;
  await loadAuthorizedRepository(actorUserId, repositoryId, deps);
  const [baseRevision, headRevision] = await Promise.all([
    db.repositoryRevision.findFirst({ where: { repositoryId, commitSha: baseSha }, select: { id: true, commitSha: true, branch: true, committedAt: true } }),
    db.repositoryRevision.findFirst({ where: { repositoryId, commitSha: headSha }, select: { id: true, commitSha: true, branch: true, committedAt: true } }),
  ]);
  const base = { sha: baseRevision?.commitSha ?? baseSha, branch: baseRevision?.branch ?? null, committedAt: baseRevision?.committedAt?.toISOString() ?? null };
  const head = { sha: headRevision?.commitSha ?? headSha, branch: headRevision?.branch ?? null, committedAt: headRevision?.committedAt?.toISOString() ?? null };
  if (!baseRevision || !headRevision) return { status: "NOT_INDEXED", base, head, modules: [], dependencies: [] };

  const [baseSnapshot, headSnapshot] = await Promise.all([
    db.graphSnapshot.findUnique({ where: { revisionId: baseRevision.id }, select: { metadata: true } }),
    db.graphSnapshot.findUnique({ where: { revisionId: headRevision.id }, select: { metadata: true } }),
  ]);
  const beforeGraph = extractStoredModuleGraph(baseSnapshot?.metadata);
  const afterGraph = extractStoredModuleGraph(headSnapshot?.metadata);
  if (!beforeGraph || !afterGraph) return { status: "NOT_INDEXED", base, head, modules: [], dependencies: [] };

  const beforeById = new Map(beforeGraph.nodes.map((node) => [node.id, node]));
  const afterById = new Map(afterGraph.nodes.map((node) => [node.id, node]));
  const modules = [...new Set([...beforeById.keys(), ...afterById.keys()])].map((id) => {
    const before = beforeById.get(id) ?? null;
    const after = afterById.get(id) ?? null;
    const changed = before && after && (before.layer !== after.layer || before.fileCount !== after.fileCount || before.path !== after.path);
    return {
      id,
      name: after?.name ?? before?.name ?? id,
      path: after?.path ?? before?.path ?? ".",
      before,
      after,
      change: !before ? "ADDED" as const : !after ? "REMOVED" as const : changed ? "CHANGED" as const : "UNCHANGED" as const,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  const edgeKey = (edge: ArchitectureGraphEdge) => `${edge.from}\0${edge.to}\0${edge.type}`;
  const beforeEdges = new Map(beforeGraph.edges.map((edge) => [edgeKey(edge), edge]));
  const afterEdges = new Map(afterGraph.edges.map((edge) => [edgeKey(edge), edge]));
  const dependencies = [...new Set([...beforeEdges.keys(), ...afterEdges.keys()])].map((key) => {
    const before = beforeEdges.get(key);
    const after = afterEdges.get(key);
    const edge = after ?? before!;
    return {
      id: key,
      from: afterGraph.nodes.find((node) => node.id === edge.from)?.name ?? beforeGraph.nodes.find((node) => node.id === edge.from)?.name ?? edge.from,
      to: afterGraph.nodes.find((node) => node.id === edge.to)?.name ?? beforeGraph.nodes.find((node) => node.id === edge.to)?.name ?? edge.to,
      type: edge.type,
      change: !before ? "ADDED" as const : !after ? "REMOVED" as const : "UNCHANGED" as const,
    };
  }).filter((edge) => edge.change !== "UNCHANGED").sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { status: "READY", base, head, modules, dependencies };
}
