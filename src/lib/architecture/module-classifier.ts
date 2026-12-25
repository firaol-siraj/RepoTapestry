import type { ParsedGraphEdge, ParsedGraphNode } from "@/lib/parsing/graph-types";
import type {
  ArchitectureGraphEdge,
  ArchitectureGraphNode,
  ArchitectureLayer,
  EdgeConfidence,
} from "@/lib/architecture/types";

type BandLayer = Exclude<ArchitectureLayer, "Unassigned">;

export interface ModuleClassification {
  readonly moduleId: string;
  readonly moduleName: string;
  readonly modulePath: string;
}

export interface ComputedModuleEdgeEvidence {
  readonly path: string;
  readonly line: number | null;
}

export interface ComputedModuleGraph {
  readonly nodes: readonly ArchitectureGraphNode[];
  readonly edges: readonly ArchitectureGraphEdge[];
  readonly edgeEvidence: Readonly<Record<string, readonly ComputedModuleEdgeEvidence[]>>;
}

const MULTI_ROOT_PREFIXES = new Set(["apps", "packages", "services"]);

/**
 * Deterministic module grouping rule for repository file paths.
 * Designed as a single config module so per-repository overrides can plug in later.
 */
export function classifyModuleForFilePath(filePath: string): ModuleClassification {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);

  if (parts.length <= 1) {
    return { moduleId: "root", moduleName: "(root)", modulePath: "." };
  }

  const first = parts[0]!;
  if (MULTI_ROOT_PREFIXES.has(first) && parts.length >= 2) {
    const modPath = `${first}/${parts[1]!}`;
    return { moduleId: modPath, moduleName: parts[1]!, modulePath: modPath };
  }

  if (first === "src") {
    if (parts[1] === "app" && parts[2] === "api") {
      return { moduleId: "src/app/api", moduleName: "app/api", modulePath: "src/app/api" };
    }
    if ((parts[1] === "components" || parts[1] === "lib") && parts.length >= 4) {
      const modPath = `src/${parts[1]!}/${parts[2]!}`;
      return { moduleId: modPath, moduleName: parts[2]!, modulePath: modPath };
    }
    if (parts.length >= 3) {
      const modPath = `src/${parts[1]!}`;
      return { moduleId: modPath, moduleName: parts[1]!, modulePath: modPath };
    }
    return { moduleId: "src", moduleName: "src", modulePath: "src" };
  }

  return { moduleId: first, moduleName: first, modulePath: first };
}

/**
 * Classifies a single file into UI, API, Service, Data, or Unassigned.
 * Path signals (weight 2) beat import signals (weight 1); ties yield Unassigned.
 */
export function classifyFileLayer(
  filePath: string,
  importedSpecifiers: readonly string[] = [],
): ArchitectureLayer {
  const p = filePath.replace(/\\/g, "/").toLowerCase();
  const scores: Record<BandLayer, number> = { UI: 0, API: 0, Service: 0, Data: 0 };

  // Path signals (weight 2)
  if (
    p.includes("/components/") ||
    p.startsWith("components/") ||
    /(?:^|\/)app\/.*page\.[jt]sx?$/.test(p) ||
    p.includes("/pages/") ||
    p.includes("/views/") ||
    p.includes("/ui/")
  ) {
    scores.UI += 2;
  }

  if (
    p.includes("/app/api/") ||
    p.startsWith("app/api/") ||
    p.includes("/routes/") ||
    p.includes("/controllers/") ||
    p.includes("/webhooks/") ||
    p.includes("/graphql/") ||
    p.includes("/trpc/")
  ) {
    scores.API += 2;
  }

  if (
    p.includes("/services/") ||
    p.startsWith("services/") ||
    p.includes("/lib/services/") ||
    p.includes("/domain/") ||
    p.includes("/workers/") ||
    p.includes("/jobs/") ||
    p.includes("/use-cases/")
  ) {
    scores.Service += 2;
  }

  if (
    p.includes("/prisma/") ||
    p.startsWith("prisma/") ||
    p.includes("/db/") ||
    p.includes("/models/") ||
    p.includes("/migrations/")
  ) {
    scores.Data += 2;
  }

  // Import signals (weight 1)
  for (const spec of importedSpecifiers) {
    const s = spec.toLowerCase();
    if (s === "react" || s.startsWith("next/") || s === "lucide-react") {
      scores.UI += 1;
    }
    if (s === "@prisma/client" || s === "pg" || s === "drizzle-orm") {
      scores.Data += 1;
    }
  }

  const entries = (Object.entries(scores) as [BandLayer, number][]).sort((a, b) => b[1] - a[1]);
  const [topLayer, topScore] = entries[0]!;
  const [, secondScore] = entries[1]!;

  if (topScore === 0 || topScore === secondScore) {
    return "Unassigned";
  }
  return topLayer;
}

/**
 * Multi-file module layer aggregation: requires >= 60% file agreement.
 */
export function aggregateModuleLayer(fileLayers: readonly ArchitectureLayer[]): ArchitectureLayer {
  if (!fileLayers.length) return "Unassigned";
  const counts = new Map<ArchitectureLayer, number>();
  for (const layer of fileLayers) {
    counts.set(layer, (counts.get(layer) ?? 0) + 1);
  }
  const sorted = [...counts.entries()]
    .filter(([layer]) => layer !== "Unassigned")
    .sort((a, b) => b[1] - a[1]);

  const top = sorted[0];
  if (!top) return "Unassigned";
  const [layer, count] = top;
  if (count / fileLayers.length >= 0.6) {
    return layer;
  }
  return "Unassigned";
}

function toBandLayer(layer: ArchitectureLayer): BandLayer {
  return layer === "Unassigned" ? "Data" : layer;
}

/**
 * Orders nodes within each band using one-pass barycenter heuristic to reduce edge crossings.
 */
export function orderNodesByBarycenter(
  nodes: readonly ArchitectureGraphNode[],
  edges: readonly ArchitectureGraphEdge[],
): ArchitectureGraphNode[] {
  const bandOrder: readonly BandLayer[] = ["UI", "API", "Service", "Data"];
  const byBand = new Map<BandLayer, ArchitectureGraphNode[]>();
  for (const band of bandOrder) {
    byBand.set(
      band,
      nodes.filter((n) => n.bandLayer === band).sort((a, b) => a.name.localeCompare(b.name)),
    );
  }

  const indexMap = new Map<string, number>();
  for (const band of bandOrder) {
    (byBand.get(band) ?? []).forEach((n, idx) => indexMap.set(n.id, idx));
  }

  for (let i = 1; i < bandOrder.length; i++) {
    const band = bandOrder[i]!;
    const bandNodes = byBand.get(band) ?? [];
    bandNodes.sort((a, b) => {
      const aNeighbors = edges
        .filter((e) => e.to === a.id || e.from === a.id)
        .map((e) => indexMap.get(e.to === a.id ? e.from : e.to))
        .filter((v): v is number => v !== undefined);
      const bNeighbors = edges
        .filter((e) => e.to === b.id || e.from === b.id)
        .map((e) => indexMap.get(e.to === b.id ? e.from : e.to))
        .filter((v): v is number => v !== undefined);
      const aAvg = aNeighbors.length
        ? aNeighbors.reduce((s, v) => s + v, 0) / aNeighbors.length
        : Number.MAX_SAFE_INTEGER;
      const bAvg = bNeighbors.length
        ? bNeighbors.reduce((s, v) => s + v, 0) / bNeighbors.length
        : Number.MAX_SAFE_INTEGER;
      if (aAvg !== bAvg) return aAvg - bAvg;
      return a.name.localeCompare(b.name);
    });
    bandNodes.forEach((n, idx) => indexMap.set(n.id, idx));
  }

  return bandOrder.flatMap((band) => byBand.get(band) ?? []);
}

/**
 * Builds the module-level architecture graph from parsed GraphNodes and GraphEdges.
 * Excludes external MODULE nodes (npm packages).
 */
export function buildModuleArchitectureGraph(
  nodes: readonly ParsedGraphNode[],
  edges: readonly ParsedGraphEdge[],
): ComputedModuleGraph {
  const internalNodes = nodes.filter(
    (n) => n.kind !== "MODULE" && !(n.metadata && n.metadata.external === true),
  );
  const nodeByKey = new Map(internalNodes.map((n) => [n.externalKey, n]));

  // Map externalKey -> filePath for internal nodes
  const fileImportsByPath = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.type !== "IMPORTS") continue;
    const src = nodeByKey.get(edge.sourceExternalKey);
    if (!src) continue;
    const spec =
      edge.metadata && typeof edge.metadata.specifier === "string"
        ? edge.metadata.specifier
        : null;
    if (spec) {
      const list = fileImportsByPath.get(src.filePath) ?? [];
      list.push(spec);
      fileImportsByPath.set(src.filePath, list);
    }
  }

  const fileNodes = internalNodes.filter((n) => n.kind === "FILE");
  const filesByModule = new Map<
    string,
    { meta: ModuleClassification; filePaths: string[]; layers: ArchitectureLayer[] }
  >();

  for (const file of fileNodes) {
    const mod = classifyModuleForFilePath(file.filePath);
    const entry = filesByModule.get(mod.moduleId) ?? {
      meta: mod,
      filePaths: [],
      layers: [],
    };
    entry.filePaths.push(file.filePath);
    entry.layers.push(classifyFileLayer(file.filePath, fileImportsByPath.get(file.filePath) ?? []));
    filesByModule.set(mod.moduleId, entry);
  }

  const rawModuleNodes: ArchitectureGraphNode[] = [...filesByModule.values()].map((entry) => {
    const layer = aggregateModuleLayer(entry.layers);
    return {
      id: entry.meta.moduleId,
      name: entry.meta.moduleName,
      layer,
      bandLayer: toBandLayer(layer),
      fileCount: entry.filePaths.length,
      path: entry.meta.modulePath,
      inferred: layer === "Unassigned",
    };
  });

  // Aggregate internal module-to-module edges
  interface EdgeAcc {
    from: string;
    to: string;
    type: string;
    hasVerified: boolean;
    count: number;
    evidence: ComputedModuleEdgeEvidence[];
  }
  const edgeAccMap = new Map<string, EdgeAcc>();

  for (const edge of edges) {
    if (edge.type === "CONTAINS") continue;
    const src = nodeByKey.get(edge.sourceExternalKey);
    const dst = nodeByKey.get(edge.targetExternalKey);
    if (!src || !dst) continue;

    const srcMod = classifyModuleForFilePath(src.filePath).moduleId;
    const dstMod = classifyModuleForFilePath(dst.filePath).moduleId;
    if (srcMod === dstMod) continue;

    const key = `${srcMod}->${dstMod}`;
    const rawConfidence = edge.metadata?.confidence;
    const confidence: EdgeConfidence =
      rawConfidence === "inferred" || rawConfidence === "possible" ? "inferred" : "verified";

    const evPath =
      edge.metadata && typeof edge.metadata.sourceFilePath === "string"
        ? edge.metadata.sourceFilePath
        : src.filePath;
    const evLine =
      edge.metadata && typeof edge.metadata.sourceLine === "number"
        ? edge.metadata.sourceLine
        : null;

    const acc = edgeAccMap.get(key) ?? {
      from: srcMod,
      to: dstMod,
      type: edge.type,
      hasVerified: false,
      count: 0,
      evidence: [],
    };
    if (confidence === "verified") acc.hasVerified = true;
    acc.count += 1;
    if (acc.evidence.length < 10) {
      acc.evidence.push({ path: evPath, line: evLine });
    }
    edgeAccMap.set(key, acc);
  }

  const moduleEdges: ArchitectureGraphEdge[] = [];
  const edgeEvidence: Record<string, ComputedModuleEdgeEvidence[]> = {};
  let idx = 1;
  for (const acc of edgeAccMap.values()) {
    const id = `edge_${idx++}`;
    moduleEdges.push({
      id,
      from: acc.from,
      to: acc.to,
      type: acc.type,
      confidence: acc.hasVerified ? "verified" : "inferred",
      count: acc.count,
    });
    edgeEvidence[id] = acc.evidence;
  }

  const orderedNodes = orderNodesByBarycenter(rawModuleNodes, moduleEdges);
  return { nodes: orderedNodes, edges: moduleEdges, edgeEvidence };
}
