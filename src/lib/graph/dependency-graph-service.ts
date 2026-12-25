import "server-only";
import { z } from "zod";
import type { GraphEdgeType, GraphNodeKind } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import {
  normalizeEdgeConfidence,
  type EdgeConfidence,
  type GraphEvidenceSite,
  type ResolutionStatus,
} from "@/lib/parsing/graph-types";
import { ServiceError } from "@/lib/services/errors";
import {
  canUserReadRepository,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import {
  requireWorkspaceMembership,
  type PrismaExecutor,
} from "@/lib/services/workspace-service";

export const MAX_GRAPH_PAGE_LIMIT = 100;
export const DEFAULT_GRAPH_PAGE_LIMIT = 50;
export const MAX_TRAVERSAL_DEPTH = 3;
export const MAX_TRAVERSAL_NODES = 200;
export const MAX_TRAVERSAL_EDGES = 400;

const GRAPH_NODE_KINDS = [
  "FILE",
  "MODULE",
  "NAMESPACE",
  "CLASS",
  "COMPONENT",
  "INTERFACE",
  "STRUCT",
  "ENUM",
  "FUNCTION",
  "METHOD",
  "VARIABLE",
  "CONSTANT",
  "TYPE_ALIAS",
  "PROPERTY",
] as const;

const GRAPH_EDGE_TYPES = [
  "IMPORTS",
  "EXPORTS",
  "CALLS",
  "EXTENDS",
  "IMPLEMENTS",
  "DEPENDS_ON",
  "CONTAINS",
  "REFERENCES",
] as const;

export const dependencyGraphQuerySchema = z.object({
  kind: z.enum(GRAPH_NODE_KINDS).optional(),
  edgeType: z.enum(GRAPH_EDGE_TYPES).optional(),
  confidence: z.enum(["confirmed", "inferred", "possible"]).optional(),
  resolutionStatus: z.enum(["resolved", "unresolved"]).optional(),
  filePath: z.string().trim().min(1).max(512).optional(),
  focusNodeId: z.string().trim().min(1).max(128).optional(),
  direction: z.enum(["both", "incoming", "outgoing"]).default("both"),
  depth: z.coerce.number().int().min(0).max(MAX_TRAVERSAL_DEPTH).default(1),
  cursor: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_GRAPH_PAGE_LIMIT)
    .default(DEFAULT_GRAPH_PAGE_LIMIT),
});

export type DependencyGraphQuery = z.infer<typeof dependencyGraphQuerySchema>;

export interface DependencyGraphNodeView {
  readonly id: string;
  readonly externalKey: string;
  readonly kind: GraphNodeKind;
  readonly name: string;
  readonly qualifiedName: string;
  readonly filePath: string;
  readonly language: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly signature: string | null;
}

export interface DependencyGraphEdgeView {
  readonly id: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly type: GraphEdgeType;
  readonly confidence: EdgeConfidence;
  readonly resolutionStatus: ResolutionStatus;
  readonly sourceFilePath: string | null;
  readonly sourceLine: number | null;
  readonly evidenceSites: readonly GraphEvidenceSite[];
  readonly evidenceTruncated: boolean;
}

export interface DependencyGraphResponse {
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly summary: {
    readonly totalNodes: number;
    readonly totalEdges: number;
    readonly returnedNodes: number;
    readonly returnedEdges: number;
    readonly truncated: boolean;
  };
  readonly nodes: readonly DependencyGraphNodeView[];
  readonly edges: readonly DependencyGraphEdgeView[];
  readonly nextCursor: string | null;
}

export interface DependencyGraphServiceDeps extends RepositoryAccessDeps {
  readonly db?: PrismaExecutor;
}

function parseEvidenceMetadata(
  rawMetadata: unknown,
  targetExternalKey?: string,
): {
  readonly confidence: EdgeConfidence;
  readonly resolutionStatus: ResolutionStatus;
  readonly sourceFilePath: string | null;
  readonly sourceLine: number | null;
  readonly evidenceSites: readonly GraphEvidenceSite[];
  readonly evidenceTruncated: boolean;
} {
  const meta =
    rawMetadata && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)
      ? (rawMetadata as Record<string, unknown>)
      : {};

  const resolutionStatus: ResolutionStatus =
    meta.resolutionStatus === "resolved" || meta.resolutionStatus === "unresolved"
      ? meta.resolutionStatus
      : targetExternalKey?.startsWith("unresolved::")
        ? "unresolved"
        : "resolved";

  const confidence = normalizeEdgeConfidence(
    meta.confidence,
    resolutionStatus === "unresolved" ? "possible" : "confirmed",
    resolutionStatus,
  );

  const sourceFilePath =
    typeof meta.sourceFilePath === "string" && meta.sourceFilePath.length > 0
      ? meta.sourceFilePath
      : null;
  const sourceLine = typeof meta.sourceLine === "number" ? meta.sourceLine : null;

  const evidenceSites: GraphEvidenceSite[] = [];
  if (Array.isArray(meta.evidenceSites)) {
    for (const item of meta.evidenceSites.slice(0, 20)) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { filePath?: unknown }).filePath === "string"
      ) {
        const siteObj = item as {
          filePath: string;
          line?: unknown;
          confidence?: unknown;
          resolutionStatus?: unknown;
        };
        const siteStatus: ResolutionStatus =
          siteObj.resolutionStatus === "resolved" || siteObj.resolutionStatus === "unresolved"
            ? siteObj.resolutionStatus
            : resolutionStatus;
        const siteConfidence = normalizeEdgeConfidence(
          siteObj.confidence,
          confidence,
          siteStatus,
        );
        evidenceSites.push({
          filePath: siteObj.filePath,
          line: typeof siteObj.line === "number" ? siteObj.line : null,
          confidence: siteConfidence,
          resolutionStatus: siteStatus,
        });
      }
    }
  }
  if (evidenceSites.length === 0 && sourceFilePath) {
    evidenceSites.push({
      filePath: sourceFilePath,
      line: sourceLine,
      confidence,
      resolutionStatus,
    });
  }

  return {
    confidence,
    resolutionStatus,
    sourceFilePath,
    sourceLine,
    evidenceSites,
    evidenceTruncated: meta.evidenceTruncated === true,
  };
}

function matchesEdgeFilters(
  edge: DependencyGraphEdgeView,
  query: DependencyGraphQuery,
): boolean {
  if (query.edgeType && edge.type !== query.edgeType) {
    return false;
  }
  if (query.confidence && edge.confidence !== query.confidence) {
    return false;
  }
  if (query.resolutionStatus && edge.resolutionStatus !== query.resolutionStatus) {
    return false;
  }
  return true;
}

const NODE_SELECT = {
  id: true,
  externalKey: true,
  kind: true,
  name: true,
  qualifiedName: true,
  filePath: true,
  language: true,
  startLine: true,
  endLine: true,
  signature: true,
} as const;

export async function getDependencyGraphForWorkspace(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  rawQuery: unknown = {},
  deps: DependencyGraphServiceDeps = {},
): Promise<DependencyGraphResponse> {
  const query = dependencyGraphQuerySchema.parse(rawQuery);
  const db = deps.db ?? prisma;

  try {
    await requireWorkspaceMembership(db, actorUserId, workspaceId);
  } catch {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const repository = await db.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
    select: {
      id: true,
      workspaceId: true,
      provider: true,
      externalId: true,
      owner: true,
      name: true,
      fullName: true,
      visibility: true,
    },
  });

  if (!repository) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const access = await canUserReadRepository(actorUserId, repository, deps);
  if (!access.allowed) {
    if (access.revoked) {
      throw new ServiceError("UNAUTHORIZED", 401, "GitHub access revoked, reconnect");
    }
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const [totalNodes, totalEdges] = await Promise.all([
    db.graphNode.count({ where: { repositoryId } }),
    db.graphEdge.count({ where: { repositoryId } }),
  ]);

  if (query.focusNodeId) {
    const focusNode = await db.graphNode.findFirst({
      where: {
        id: query.focusNodeId,
        repositoryId,
      },
      select: NODE_SELECT,
    });
    if (!focusNode) {
      throw new ServiceError("NOT_FOUND", 404, "Focus graph node not found.");
    }

    const nodeMap = new Map<string, DependencyGraphNodeView>([
      [focusNode.id, focusNode],
    ]);
    const edgeMap = new Map<string, DependencyGraphEdgeView>();
    let frontier = [focusNode.id];
    let truncated = false;

    for (let hop = 0; hop < query.depth && frontier.length > 0; hop += 1) {
      const whereDirection =
        query.direction === "outgoing"
          ? { sourceNodeId: { in: frontier } }
          : query.direction === "incoming"
            ? { targetNodeId: { in: frontier } }
            : {
                OR: [
                  { sourceNodeId: { in: frontier } },
                  { targetNodeId: { in: frontier } },
                ],
              };

      const hopEdges = await db.graphEdge.findMany({
        where: {
          repositoryId,
          ...(query.edgeType ? { type: query.edgeType } : {}),
          ...whereDirection,
        },
        select: {
          id: true,
          sourceNodeId: true,
          targetNodeId: true,
          type: true,
          metadata: true,
          targetNode: { select: { externalKey: true } },
        },
        orderBy: [{ id: "asc" }],
        take: MAX_TRAVERSAL_EDGES + 1,
      });

      if (hopEdges.length > MAX_TRAVERSAL_EDGES) {
        truncated = true;
      }

      const nextNodeIds = new Set<string>();
      for (const rawEdge of hopEdges.slice(0, MAX_TRAVERSAL_EDGES)) {
        if (edgeMap.size >= MAX_TRAVERSAL_EDGES) {
          truncated = true;
          break;
        }
        const parsedMeta = parseEvidenceMetadata(
          rawEdge.metadata,
          rawEdge.targetNode?.externalKey,
        );
        const edgeView: DependencyGraphEdgeView = {
          id: rawEdge.id,
          sourceNodeId: rawEdge.sourceNodeId,
          targetNodeId: rawEdge.targetNodeId,
          type: rawEdge.type,
          ...parsedMeta,
        };
        if (!matchesEdgeFilters(edgeView, query)) continue;
        edgeMap.set(edgeView.id, edgeView);
        if (!nodeMap.has(rawEdge.sourceNodeId)) nextNodeIds.add(rawEdge.sourceNodeId);
        if (!nodeMap.has(rawEdge.targetNodeId)) nextNodeIds.add(rawEdge.targetNodeId);
      }

      if (nextNodeIds.size === 0) {
        break;
      }
      if (nodeMap.size >= MAX_TRAVERSAL_NODES) {
        truncated = true;
        break;
      }

      const remainingSlots = MAX_TRAVERSAL_NODES - nodeMap.size;
      const idsToLoad = Array.from(nextNodeIds).slice(0, remainingSlots);
      if (nextNodeIds.size > remainingSlots) truncated = true;

      const loadedNodes = await db.graphNode.findMany({
        where: {
          repositoryId,
          id: { in: idsToLoad },
        },
        select: NODE_SELECT,
        orderBy: [{ id: "asc" }],
      });

      const nextFrontier: string[] = [];
      for (const loaded of loadedNodes) {
        nodeMap.set(loaded.id, loaded);
        nextFrontier.push(loaded.id);
      }
      frontier = nextFrontier;
    }

    const returnedNodes = Array.from(nodeMap.values()).filter((node) => {
      if (node.id === focusNode.id) return true;
      if (query.kind && node.kind !== query.kind) return false;
      if (query.filePath && !node.filePath.startsWith(query.filePath)) return false;
      return true;
    });
    const allowedNodeIds = new Set(returnedNodes.map((node) => node.id));
    const returnedEdges = Array.from(edgeMap.values()).filter(
      (edge) => allowedNodeIds.has(edge.sourceNodeId) && allowedNodeIds.has(edge.targetNodeId),
    );

    return {
      repositoryId,
      workspaceId,
      summary: {
        totalNodes,
        totalEdges,
        returnedNodes: returnedNodes.length,
        returnedEdges: returnedEdges.length,
        truncated,
      },
      nodes: returnedNodes,
      edges: returnedEdges,
      nextCursor: null,
    };
  }

  const pageRows = await db.graphNode.findMany({
    where: {
      repositoryId,
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.filePath ? { filePath: { startsWith: query.filePath } } : {}),
      ...(query.cursor ? { id: { gt: query.cursor } } : {}),
    },
    select: NODE_SELECT,
    orderBy: [{ id: "asc" }],
    take: query.limit + 1,
  });

  const hasMore = pageRows.length > query.limit;
  const nodes = hasMore ? pageRows.slice(0, query.limit) : pageRows;
  const nextCursor = hasMore ? (nodes[nodes.length - 1]?.id ?? null) : null;
  const nodeIds = nodes.map((n) => n.id);

  let edges: DependencyGraphEdgeView[] = [];
  let edgesTruncated = false;

  if (nodeIds.length > 0) {
    const rawEdges = await db.graphEdge.findMany({
      where: {
        repositoryId,
        ...(query.edgeType ? { type: query.edgeType } : {}),
        sourceNodeId: { in: nodeIds },
        targetNodeId: { in: nodeIds },
      },
      select: {
        id: true,
        sourceNodeId: true,
        targetNodeId: true,
        type: true,
        metadata: true,
        targetNode: { select: { externalKey: true } },
      },
      orderBy: [{ id: "asc" }],
      take: MAX_TRAVERSAL_EDGES + 1,
    });

    if (rawEdges.length > MAX_TRAVERSAL_EDGES) {
      edgesTruncated = true;
    }

    edges = rawEdges
      .slice(0, MAX_TRAVERSAL_EDGES)
      .map((rawEdge) => ({
        id: rawEdge.id,
        sourceNodeId: rawEdge.sourceNodeId,
        targetNodeId: rawEdge.targetNodeId,
        type: rawEdge.type,
        ...parseEvidenceMetadata(rawEdge.metadata, rawEdge.targetNode?.externalKey),
      }))
      .filter((edge) => matchesEdgeFilters(edge, query));
  }

  return {
    repositoryId,
    workspaceId,
    summary: {
      totalNodes,
      totalEdges,
      returnedNodes: nodes.length,
      returnedEdges: edges.length,
      truncated: hasMore || edgesTruncated,
    },
    nodes,
    edges,
    nextCursor,
  };
}
