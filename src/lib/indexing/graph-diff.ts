import type {
  GraphChangeType,
  GraphEdgeType,
  GraphEntityType,
  GraphNodeKind,
} from "@/generated/prisma/enums";
import type {
  ParsedGraphEdge,
  ParsedGraphNode,
} from "@/lib/parsing/graph-types";

export interface ComparableGraph {
  readonly nodes: readonly ParsedGraphNode[];
  readonly edges: readonly ParsedGraphEdge[];
}

export interface NodeDiffState {
  readonly externalKey: string;
  readonly kind: GraphNodeKind;
  readonly name: string;
  readonly qualifiedName: string;
  readonly filePath: string;
  readonly language: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly startColumn: number | null;
  readonly endColumn: number | null;
  readonly signature: string | null;
  readonly contentHash: string | null;
  readonly metadata: Record<string, unknown> | null;
}

export interface EdgeDiffState {
  readonly sourceExternalKey: string;
  readonly targetExternalKey: string;
  readonly type: GraphEdgeType;
  readonly metadata: Record<string, unknown> | null;
}

export interface GraphNodeChangeItem {
  readonly entityKey: string;
  readonly changeType: GraphChangeType;
  readonly node: ParsedGraphNode;
  readonly beforeState: NodeDiffState | null;
  readonly afterState: NodeDiffState | null;
}

export interface GraphEdgeChangeItem {
  readonly entityKey: string;
  readonly changeType: GraphChangeType;
  readonly edge: ParsedGraphEdge;
  readonly beforeState: EdgeDiffState | null;
  readonly afterState: EdgeDiffState | null;
}

export interface GraphChangeRecordInput {
  readonly entityType: GraphEntityType;
  readonly entityKey: string;
  readonly changeType: GraphChangeType;
  readonly beforeState: Record<string, unknown> | null;
  readonly afterState: Record<string, unknown> | null;
}

export interface GraphDiffSummary {
  readonly addedNodes: number;
  readonly modifiedNodes: number;
  readonly deletedNodes: number;
  readonly addedEdges: number;
  readonly modifiedEdges: number;
  readonly deletedEdges: number;
  readonly totalChanges: number;
  readonly hasChanges: boolean;
}

export interface GraphDiffResult {
  readonly nodeChanges: {
    readonly added: readonly GraphNodeChangeItem[];
    readonly modified: readonly GraphNodeChangeItem[];
    readonly deleted: readonly GraphNodeChangeItem[];
  };
  readonly edgeChanges: {
    readonly added: readonly GraphEdgeChangeItem[];
    readonly modified: readonly GraphEdgeChangeItem[];
    readonly deleted: readonly GraphEdgeChangeItem[];
  };
  readonly changes: readonly GraphChangeRecordInput[];
  readonly summary: GraphDiffSummary;
}

export function buildEdgeEntityKey(edge: {
  sourceExternalKey: string;
  targetExternalKey: string;
  type: GraphEdgeType;
}): string {
  return `${edge.sourceExternalKey}::${edge.type}::${edge.targetExternalKey}`;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

function canonicalJsonEquals(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(canonicalizeValue(a ?? null)) ===
    JSON.stringify(canonicalizeValue(b ?? null))
  );
}

function toNodeDiffState(node: ParsedGraphNode): NodeDiffState {
  return {
    externalKey: node.externalKey,
    kind: node.kind,
    name: node.name,
    qualifiedName: node.qualifiedName,
    filePath: node.filePath,
    language: node.language,
    startLine: node.startLine,
    endLine: node.endLine,
    startColumn: node.startColumn,
    endColumn: node.endColumn,
    signature: node.signature,
    contentHash: node.contentHash,
    metadata: node.metadata,
  };
}

function toEdgeDiffState(edge: ParsedGraphEdge): EdgeDiffState {
  return {
    sourceExternalKey: edge.sourceExternalKey,
    targetExternalKey: edge.targetExternalKey,
    type: edge.type,
    metadata: edge.metadata,
  };
}

function nodesEqual(a: ParsedGraphNode, b: ParsedGraphNode): boolean {
  return (
    a.kind === b.kind &&
    a.name === b.name &&
    a.qualifiedName === b.qualifiedName &&
    a.filePath === b.filePath &&
    a.language === b.language &&
    a.startLine === b.startLine &&
    a.endLine === b.endLine &&
    a.startColumn === b.startColumn &&
    a.endColumn === b.endColumn &&
    a.signature === b.signature &&
    a.contentHash === b.contentHash &&
    canonicalJsonEquals(a.metadata, b.metadata)
  );
}

function edgesEqual(a: ParsedGraphEdge, b: ParsedGraphEdge): boolean {
  return canonicalJsonEquals(a.metadata, b.metadata);
}

/**
 * Computes deterministic node and edge differences between `previous` and `next` graphs
 * using stable external keys and meaningful structural/content properties.
 */
export function diffGraphs(
  previous: ComparableGraph,
  next: ComparableGraph,
): GraphDiffResult {
  const prevNodes = new Map<string, ParsedGraphNode>();
  for (const node of previous.nodes) {
    prevNodes.set(node.externalKey, node);
  }

  const nextNodes = new Map<string, ParsedGraphNode>();
  for (const node of next.nodes) {
    nextNodes.set(node.externalKey, node);
  }

  const addedNodes: GraphNodeChangeItem[] = [];
  const modifiedNodes: GraphNodeChangeItem[] = [];
  const deletedNodes: GraphNodeChangeItem[] = [];

  for (const [key, nextNode] of nextNodes) {
    const prevNode = prevNodes.get(key);
    if (!prevNode) {
      addedNodes.push({
        entityKey: key,
        changeType: "ADDED",
        node: nextNode,
        beforeState: null,
        afterState: toNodeDiffState(nextNode),
      });
    } else if (!nodesEqual(prevNode, nextNode)) {
      modifiedNodes.push({
        entityKey: key,
        changeType: "MODIFIED",
        node: nextNode,
        beforeState: toNodeDiffState(prevNode),
        afterState: toNodeDiffState(nextNode),
      });
    }
  }

  for (const [key, prevNode] of prevNodes) {
    if (!nextNodes.has(key)) {
      deletedNodes.push({
        entityKey: key,
        changeType: "DELETED",
        node: prevNode,
        beforeState: toNodeDiffState(prevNode),
        afterState: null,
      });
    }
  }

  const prevEdges = new Map<string, ParsedGraphEdge>();
  for (const edge of previous.edges) {
    prevEdges.set(buildEdgeEntityKey(edge), edge);
  }

  const nextEdges = new Map<string, ParsedGraphEdge>();
  for (const edge of next.edges) {
    nextEdges.set(buildEdgeEntityKey(edge), edge);
  }

  const addedEdges: GraphEdgeChangeItem[] = [];
  const modifiedEdges: GraphEdgeChangeItem[] = [];
  const deletedEdges: GraphEdgeChangeItem[] = [];

  for (const [key, nextEdge] of nextEdges) {
    const prevEdge = prevEdges.get(key);
    if (!prevEdge) {
      addedEdges.push({
        entityKey: key,
        changeType: "ADDED",
        edge: nextEdge,
        beforeState: null,
        afterState: toEdgeDiffState(nextEdge),
      });
    } else if (!edgesEqual(prevEdge, nextEdge)) {
      modifiedEdges.push({
        entityKey: key,
        changeType: "MODIFIED",
        edge: nextEdge,
        beforeState: toEdgeDiffState(prevEdge),
        afterState: toEdgeDiffState(nextEdge),
      });
    }
  }

  for (const [key, prevEdge] of prevEdges) {
    if (!nextEdges.has(key)) {
      deletedEdges.push({
        entityKey: key,
        changeType: "DELETED",
        edge: prevEdge,
        beforeState: toEdgeDiffState(prevEdge),
        afterState: null,
      });
    }
  }

  const byKey = <T extends { entityKey: string }>(a: T, b: T) =>
    a.entityKey.localeCompare(b.entityKey);

  addedNodes.sort(byKey);
  modifiedNodes.sort(byKey);
  deletedNodes.sort(byKey);
  addedEdges.sort(byKey);
  modifiedEdges.sort(byKey);
  deletedEdges.sort(byKey);

  const changes: GraphChangeRecordInput[] = [
    ...addedNodes,
    ...modifiedNodes,
    ...deletedNodes,
  ].map((item) => ({
    entityType: "NODE" as const,
    entityKey: item.entityKey,
    changeType: item.changeType,
    beforeState: item.beforeState as Record<string, unknown> | null,
    afterState: item.afterState as Record<string, unknown> | null,
  }));

  for (const item of [...addedEdges, ...modifiedEdges, ...deletedEdges]) {
    changes.push({
      entityType: "EDGE",
      entityKey: item.entityKey,
      changeType: item.changeType,
      beforeState: item.beforeState as Record<string, unknown> | null,
      afterState: item.afterState as Record<string, unknown> | null,
    });
  }

  const totalChanges = changes.length;

  return {
    nodeChanges: {
      added: addedNodes,
      modified: modifiedNodes,
      deleted: deletedNodes,
    },
    edgeChanges: {
      added: addedEdges,
      modified: modifiedEdges,
      deleted: deletedEdges,
    },
    changes,
    summary: {
      addedNodes: addedNodes.length,
      modifiedNodes: modifiedNodes.length,
      deletedNodes: deletedNodes.length,
      addedEdges: addedEdges.length,
      modifiedEdges: modifiedEdges.length,
      deletedEdges: deletedEdges.length,
      totalChanges,
      hasChanges: totalChanges > 0,
    },
  };
}
