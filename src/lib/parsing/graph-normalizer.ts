import type {
  NormalizedParsedGraph,
  ParsedGraphEdge,
  ParsedGraphNode,
} from "@/lib/parsing/graph-types";

function compareStableText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deduplicates nodes by `externalKey`, deduplicates edges by
 * `(sourceExternalKey, targetExternalKey, type)`, drops dangling edges,
 * and returns a deterministically sorted graph ready for persistence.
 */
export function normalizeParsedGraph(
  rawNodes: readonly ParsedGraphNode[],
  rawEdges: readonly ParsedGraphEdge[],
): NormalizedParsedGraph {
  const nodeMap = new Map<string, ParsedGraphNode>();
  let deduplicatedNodeCount = 0;

  for (const node of rawNodes) {
    if (nodeMap.has(node.externalKey)) {
      deduplicatedNodeCount++;
      continue;
    }
    nodeMap.set(node.externalKey, node);
  }

  const edgeMap = new Map<string, ParsedGraphEdge>();
  let deduplicatedEdgeCount = 0;
  let droppedDanglingEdgeCount = 0;

  for (const edge of rawEdges) {
    if (
      !nodeMap.has(edge.sourceExternalKey) ||
      !nodeMap.has(edge.targetExternalKey)
    ) {
      droppedDanglingEdgeCount++;
      continue;
    }

    const key = `${edge.sourceExternalKey}\0${edge.targetExternalKey}\0${edge.type}`;
    if (edgeMap.has(key)) {
      deduplicatedEdgeCount++;
      continue;
    }
    edgeMap.set(key, edge);
  }

  const nodes = Array.from(nodeMap.values()).sort((a, b) =>
    compareStableText(a.externalKey, b.externalKey),
  );

  const edges = Array.from(edgeMap.values()).sort((a, b) => {
    const srcCmp = compareStableText(a.sourceExternalKey, b.sourceExternalKey);
    if (srcCmp !== 0) return srcCmp;
    const tgtCmp = compareStableText(a.targetExternalKey, b.targetExternalKey);
    if (tgtCmp !== 0) return tgtCmp;
    return compareStableText(a.type, b.type);
  });

  return {
    nodes,
    edges,
    stats: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      deduplicatedNodeCount,
      deduplicatedEdgeCount,
      droppedDanglingEdgeCount,
    },
  };
}
