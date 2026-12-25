import {
  normalizeEdgeConfidence,
  type EdgeConfidence,
  type GraphEvidenceSite,
  type NormalizedParsedGraph,
  type ParsedGraphEdge,
  type ParsedGraphNode,
  type ResolutionStatus,
} from "@/lib/parsing/graph-types";

export const MAX_EVIDENCE_SITES_PER_EDGE = 20;

const CONFIDENCE_RANK: Readonly<Record<EdgeConfidence, number>> = {
  possible: 1,
  inferred: 2,
  confirmed: 3,
};

function compareStableText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inferResolutionStatus(edge: ParsedGraphEdge): ResolutionStatus {
  const raw = edge.metadata?.resolutionStatus;
  if (raw === "resolved" || raw === "unresolved") {
    return raw;
  }
  return edge.targetExternalKey.startsWith("unresolved::") ? "unresolved" : "resolved";
}

function inferEdgeConfidence(edge: ParsedGraphEdge, resolutionStatus: ResolutionStatus): EdgeConfidence {
  const fallback: EdgeConfidence = resolutionStatus === "unresolved" ? "possible" : "confirmed";
  return normalizeEdgeConfidence(edge.metadata?.confidence, fallback, resolutionStatus);
}

function extractEvidenceSitesWithCertainty(
  edge: ParsedGraphEdge,
  edgeConfidence: EdgeConfidence,
  edgeResolutionStatus: ResolutionStatus,
): GraphEvidenceSite[] {
  const sites: GraphEvidenceSite[] = [];
  const meta = edge.metadata;
  if (!meta) return sites;

  if (Array.isArray(meta.evidenceSites) && meta.evidenceSites.length > 0) {
    for (const rawSite of meta.evidenceSites) {
      if (
        rawSite &&
        typeof rawSite === "object" &&
        typeof (rawSite as { filePath?: unknown }).filePath === "string" &&
        (rawSite as { filePath: string }).filePath.length > 0
      ) {
        const siteObj = rawSite as {
          filePath: string;
          line?: unknown;
          confidence?: unknown;
          resolutionStatus?: unknown;
        };
        const siteStatus: ResolutionStatus =
          siteObj.resolutionStatus === "resolved" || siteObj.resolutionStatus === "unresolved"
            ? siteObj.resolutionStatus
            : edgeResolutionStatus;
        const siteConfidence = normalizeEdgeConfidence(
          siteObj.confidence,
          edgeConfidence,
          siteStatus,
        );
        sites.push({
          filePath: siteObj.filePath,
          line: typeof siteObj.line === "number" ? siteObj.line : null,
          confidence: siteConfidence,
          resolutionStatus: siteStatus,
        });
      }
    }
    return sites;
  }

  if (typeof meta.sourceFilePath === "string" && meta.sourceFilePath.length > 0) {
    const line = typeof meta.sourceLine === "number" ? meta.sourceLine : null;
    sites.push({
      filePath: meta.sourceFilePath,
      line,
      confidence: edgeConfidence,
      resolutionStatus: edgeResolutionStatus,
    });
  }
  return sites;
}

const EVIDENCE_META_KEYS = new Set([
  "confidence",
  "resolutionStatus",
  "sourceFilePath",
  "sourceLine",
  "evidenceSites",
  "evidenceTruncated",
]);

function mergeScalarMetaValue(a: unknown, b: unknown): unknown {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (typeof a === "boolean" && typeof b === "boolean") {
    return a || b;
  }
  if (typeof a === "string" && typeof b === "string") {
    return compareStableText(a, b) <= 0 ? a : b;
  }
  if (typeof a === "number" && typeof b === "number") {
    return Math.min(a, b);
  }
  const aJson = JSON.stringify(a);
  const bJson = JSON.stringify(b);
  return compareStableText(aJson, bJson) <= 0 ? a : b;
}

function mergeNonEvidenceMetadata(
  existingMeta: Record<string, unknown> | null,
  incomingMeta: Record<string, unknown> | null,
): Record<string, unknown> {
  const keys = new Set<string>();
  for (const source of [existingMeta, incomingMeta]) {
    if (!source) continue;
    for (const key of Object.keys(source)) {
      if (!EVIDENCE_META_KEYS.has(key)) keys.add(key);
    }
  }
  const merged: Record<string, unknown> = {};
  for (const key of Array.from(keys).sort(compareStableText)) {
    merged[key] = mergeScalarMetaValue(existingMeta?.[key], incomingMeta?.[key]);
  }
  return merged;
}

function deduplicateAndSortSites(sites: readonly GraphEvidenceSite[]): {
  readonly boundedSites: GraphEvidenceSite[];
  readonly truncated: boolean;
} {
  const siteMap = new Map<string, GraphEvidenceSite>();
  for (const site of sites) {
    const resolutionStatus: ResolutionStatus = site.resolutionStatus ?? "resolved";
    const confidence: EdgeConfidence = site.confidence ?? "confirmed";
    const key = `${site.filePath}\0${site.line ?? ""}\0${resolutionStatus}\0${confidence}`;
    if (!siteMap.has(key)) {
      siteMap.set(key, {
        filePath: site.filePath,
        line: site.line,
        confidence,
        resolutionStatus,
      });
    }
  }
  const sorted = Array.from(siteMap.values()).sort((a, b) => {
    const pathCmp = compareStableText(a.filePath, b.filePath);
    if (pathCmp !== 0) return pathCmp;
    const lineCmp =
      (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER);
    if (lineCmp !== 0) return lineCmp;
    const statusCmp = compareStableText(
      a.resolutionStatus ?? "resolved",
      b.resolutionStatus ?? "resolved",
    );
    if (statusCmp !== 0) return statusCmp;
    return (
      CONFIDENCE_RANK[b.confidence ?? "confirmed"] -
      CONFIDENCE_RANK[a.confidence ?? "confirmed"]
    );
  });
  return {
    boundedSites: sorted.slice(0, MAX_EVIDENCE_SITES_PER_EDGE),
    truncated: sorted.length > MAX_EVIDENCE_SITES_PER_EDGE,
  };
}

/**
 * Merges two edges sharing `(sourceExternalKey, targetExternalKey, type)`:
 * - Per-site certainty: each entry in `evidenceSites` retains its own `confidence`
 *   and `resolutionStatus` so a `confirmed` site never disguises a `possible` site.
 * - Aggregate edge `confidence`: strongest defensible rank (`confirmed > inferred > possible`)
 *   established by any supporting site for the `(source, target, type)` relationship.
 * - Aggregate edge `resolutionStatus`: `resolved` if any supporting site is `resolved`.
 * - Non-evidence metadata: merged deterministically in sorted key order (logical OR for
 *   booleans such as `reExport`/`constructorCall`, stable min for scalars), independent of input order.
 * - Evidence sites: deduplicated, deterministically sorted, and capped at 20 sites
 *   with `evidenceTruncated: true` when any sites are omitted.
 */
function mergeDuplicateEdges(
  existing: ParsedGraphEdge,
  incoming: ParsedGraphEdge,
): ParsedGraphEdge {
  const existingStatus = inferResolutionStatus(existing);
  const incomingStatus = inferResolutionStatus(incoming);
  const resolutionStatus: ResolutionStatus =
    existingStatus === "resolved" || incomingStatus === "resolved" ? "resolved" : "unresolved";

  const existingConf = inferEdgeConfidence(existing, existingStatus);
  const incomingConf = inferEdgeConfidence(incoming, incomingStatus);
  const confidence =
    CONFIDENCE_RANK[incomingConf] > CONFIDENCE_RANK[existingConf]
      ? incomingConf
      : existingConf;

  const { boundedSites, truncated } = deduplicateAndSortSites([
    ...extractEvidenceSitesWithCertainty(existing, existingConf, existingStatus),
    ...extractEvidenceSitesWithCertainty(incoming, incomingConf, incomingStatus),
  ]);
  const evidenceTruncated =
    Boolean(existing.metadata?.evidenceTruncated) ||
    Boolean(incoming.metadata?.evidenceTruncated) ||
    truncated;
  const primarySite = boundedSites[0] ?? null;

  const mergedMeta: Record<string, unknown> = {
    ...mergeNonEvidenceMetadata(existing.metadata, incoming.metadata),
    confidence,
    resolutionStatus,
    ...(primarySite
      ? {
          sourceFilePath: primarySite.filePath,
          sourceLine: primarySite.line,
          evidenceSites: boundedSites,
        }
      : {}),
    ...(evidenceTruncated ? { evidenceTruncated: true } : {}),
  };

  return {
    sourceExternalKey: existing.sourceExternalKey,
    targetExternalKey: existing.targetExternalKey,
    type: existing.type,
    metadata: mergedMeta,
  };
}

function finalizeEdgeEvidence(edge: ParsedGraphEdge): ParsedGraphEdge {
  const resolutionStatus = inferResolutionStatus(edge);
  const confidence = inferEdgeConfidence(edge, resolutionStatus);
  const { boundedSites, truncated } = deduplicateAndSortSites(
    extractEvidenceSitesWithCertainty(edge, confidence, resolutionStatus),
  );
  const evidenceTruncated = Boolean(edge.metadata?.evidenceTruncated) || truncated;
  const primarySite = boundedSites[0] ?? null;

  return {
    sourceExternalKey: edge.sourceExternalKey,
    targetExternalKey: edge.targetExternalKey,
    type: edge.type,
    metadata: {
      ...mergeNonEvidenceMetadata(edge.metadata, null),
      confidence,
      resolutionStatus,
      ...(primarySite
        ? {
            sourceFilePath: primarySite.filePath,
            sourceLine: primarySite.line,
            evidenceSites: boundedSites,
          }
        : {}),
      ...(evidenceTruncated ? { evidenceTruncated: true } : {}),
    },
  };
}

/**
 * Deduplicates nodes by `externalKey`, merges duplicate edges by
 * `(sourceExternalKey, targetExternalKey, type)` while retaining bounded evidence,
 * drops dangling edges, and returns a deterministically sorted graph ready for persistence.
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

  for (const rawEdge of rawEdges) {
    if (
      !nodeMap.has(rawEdge.sourceExternalKey) ||
      !nodeMap.has(rawEdge.targetExternalKey)
    ) {
      droppedDanglingEdgeCount++;
      continue;
    }

    const edge = finalizeEdgeEvidence(rawEdge);
    const key = `${edge.sourceExternalKey}\0${edge.targetExternalKey}\0${edge.type}`;
    const existing = edgeMap.get(key);
    if (existing) {
      deduplicatedEdgeCount++;
      edgeMap.set(key, mergeDuplicateEdges(existing, edge));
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
