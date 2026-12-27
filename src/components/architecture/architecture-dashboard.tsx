"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  GitBranch,
  GitCompare,
  Maximize2,
  Menu,
  Minus,
  PanelRight,
  Plus,
  Search,
} from "lucide-react";
import {
  ALL_LAYERS,
  formatSymbolKind,
  getEdgeTypeLabel,
  LAYER_META,
} from "@/components/architecture/architecture-constants";
import { ArchitectureInspector } from "@/components/architecture/architecture-inspector";
import { ArchitectureLegend } from "@/components/architecture/architecture-legend";
import { ArchitectureOnboarding } from "@/components/architecture/architecture-onboarding";
import { SymbolSearchResults } from "@/components/architecture/symbol-search-results";
import { inSymbolCategory, SYMBOL_CATEGORIES, symbolCategoryLabel, type SymbolCategory } from "@/lib/architecture/symbol-categories";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchRepository,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
  type DashboardWorkspaceLink,
} from "@/components/dashboard/dashboard-sidebar";
import {
  STITCH_ARCH_FIXTURE_EDGE_DETAILS,
  STITCH_ARCH_FIXTURE_GRAPH,
  STITCH_ARCH_FIXTURE_MODULE_DETAILS,
  STITCH_ARCH_FIXTURE_REVISIONS,
} from "@/lib/architecture/fixture";
import type {
  ArchitectureDepth,
  ArchitectureEdgeDetailResponse,
  ArchitectureGraphEdge,
  ArchitectureGraphNode,
  ArchitectureGraphResponse,
  ArchitectureLayer,
  ArchitectureModuleDetailResponse,
  ArchitecturePathResponse,
  ArchitectureRevisionOption,
} from "@/lib/architecture/types";

type BandLayer = Exclude<ArchitectureLayer, "Unassigned">;

const BANDS: ReadonlyArray<{ id: BandLayer; label: string; bandClass: string }> = [
  { id: "UI", label: "UI", bandClass: "strata-band-a" },
  { id: "API", label: "API", bandClass: "strata-band-b" },
  { id: "Service", label: "SERVICE", bandClass: "strata-band-a" },
  { id: "Data", label: "DATA", bandClass: "strata-band-b" },
];

const LAYER_DOT_COLOR: Readonly<Record<ArchitectureLayer, string>> = {
  UI: "#FBBF24",
  API: "#38BDF8",
  Service: "#7D84FF",
  Data: "#34D399",
  Unassigned: "#727183",
};

interface EdgeGeometry {
  readonly id: string;
  readonly d: string;
  readonly isHorizontal: boolean;
  readonly active: boolean;
  readonly selected: boolean;
  readonly inferred: boolean;
  readonly dimmed: boolean;
  readonly edge: ArchitectureGraphEdge;
}

const ONBOARDING_STORAGE_KEY = "repotapestry:arch-onboarding-dismissed:v1";

function synthesizeModuleDetail(
  node: ArchitectureGraphNode,
  edges: readonly ArchitectureGraphEdge[],
  nodes: readonly ArchitectureGraphNode[],
): ArchitectureModuleDetailResponse {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const usedBy = edges
    .filter((e) => e.to === node.id)
    .map((e) => ({ id: e.from, name: nodeMap.get(e.from)?.name ?? e.from }));
  const dependsOn = edges
    .filter((e) => e.from === node.id)
    .map((e) => ({
      id: e.to,
      name: nodeMap.get(e.to)?.name ?? e.to,
      confidence: e.confidence,
    }));

  return {
    id: node.id,
    name: node.name,
    layer: node.layer,
    summary: `${node.fileCount} ${node.fileCount === 1 ? "file" : "files"} · ${node.layer} layer`,
    fileCount: node.fileCount,
    path: node.path,
    usedBy,
    dependsOn,
    evidence: {
      path: null,
      line: null,
      snippet: [],
      unavailableReason: "Evidence location unavailable. Re-index to see source evidence.",
    },
  };
}

function synthesizeEdgeDetail(
  edge: ArchitectureGraphEdge,
  nodes: readonly ArchitectureGraphNode[],
): ArchitectureEdgeDetailResponse {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  return {
    id: edge.id,
    from: { id: edge.from, name: nodeMap.get(edge.from)?.name ?? edge.from },
    to: { id: edge.to, name: nodeMap.get(edge.to)?.name ?? edge.to },
    type: edge.type,
    confidence: edge.confidence,
    count: edge.count,
    evidence: [],
  };
}

function findShortestPath(
  fromId: string,
  toId: string,
  edges: readonly ArchitectureGraphEdge[],
): ArchitecturePathResponse | null {
  if (fromId === toId) {
    return { from: fromId, to: toId, nodeIds: [fromId], edgeIds: [], hops: 0 };
  }
  const queue: Array<{ nodeId: string; nodeIds: string[]; edgeIds: string[] }> = [
    { nodeId: fromId, nodeIds: [fromId], edgeIds: [] },
  ];
  const visited = new Set<string>([fromId]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.from !== current.nodeId) continue;
      if (visited.has(edge.to)) continue;
      const nextNodes = [...current.nodeIds, edge.to];
      const nextEdges = [...current.edgeIds, edge.id];
      if (edge.to === toId) {
        return {
          from: fromId,
          to: toId,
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

export function ArchitectureDashboard({
  user,
  workspaces,
  workspaceName,
  workspaceId,
  repositories,
  fontClassName,
  useFixture = true,
  initialGraph,
  initialRevisions,
  initialSelectedNodeId,
  initialSelectedEdgeId,
  initialOnly = false,
  initialModuleQuery = "",
  loadError = null,
  aiEnabled = true,
  repositoryExcluded = false,
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  workspaceName: string;
  workspaceId?: string;
  repositories: readonly DashboardSearchRepository[];
  fontClassName: string;
  useFixture?: boolean;
  initialGraph?: ArchitectureGraphResponse;
  initialRevisions?: readonly ArchitectureRevisionOption[];
  initialSelectedNodeId?: string;
  initialSelectedEdgeId?: string;
  initialOnly?: boolean;
  initialModuleQuery?: string;
  loadError?: string | null;
  aiEnabled?: boolean;
  repositoryExcluded?: boolean;
}) {
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);

  const [graph, setGraph] = useState<ArchitectureGraphResponse>(() =>
    useFixture ? STITCH_ARCH_FIXTURE_GRAPH : (initialGraph ?? STITCH_ARCH_FIXTURE_GRAPH),
  );
  const revisions = useFixture
    ? STITCH_ARCH_FIXTURE_REVISIONS
    : (initialRevisions ?? []);

  const [depth, setDepth] = useState<ArchitectureDepth>(graph.depth);
  const [symbolRef, setSymbolRef] = useState(graph.commit ?? graph.ref);
  const [symbolCursor, setSymbolCursor] = useState<string | undefined>();
  const [symbolPages, setSymbolPages] = useState<(string | undefined)[]>([]);
  const [loadedSymbolKey, setLoadedSymbolKey] = useState<string | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const graphRequestRef = useRef<AbortController | null>(null);
  const [focusModuleId, setFocusModuleId] = useState<string | undefined>(initialSelectedNodeId);
  const [enabledLayers, setEnabledLayers] = useState<ArchitectureLayer[]>([...ALL_LAYERS]);
  const [selectedOnly, setSelectedOnly] = useState(initialOnly);
  const [moduleQuery, setModuleQuery] = useState(initialModuleQuery);
  const [symbolCategory, setSymbolCategory] = useState<SymbolCategory>("all");
  const [selectedNodeId, setSelectedNodeId] = useState<string>(
    initialSelectedNodeId ?? (useFixture ? "billing-engine" : (graph.nodes[0]?.id ?? "")),
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(
    initialSelectedEdgeId ?? null,
  );
  const [liveModuleDetail, setLiveModuleDetail] =
    useState<ArchitectureModuleDetailResponse | null>(null);
  const [liveEdgeDetail, setLiveEdgeDetail] =
    useState<ArchitectureEdgeDetailResponse | null>(null);
  const [isGraphLoading, setIsGraphLoading] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [desktopInspectorOpen, setDesktopInspectorOpen] = useState(true);
  const [tabletInspectorOpen, setTabletInspectorOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const onboardingDismissed = useSyncExternalStore(
    (onStoreChange) => {
      window.addEventListener("storage", onStoreChange);
      window.addEventListener("arch-onboarding-change", onStoreChange);
      return () => {
        window.removeEventListener("storage", onStoreChange);
        window.removeEventListener("arch-onboarding-change", onStoreChange);
      };
    },
    () => {
      try {
        return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1";
      } catch {
        return false;
      }
    },
    () => true,
  );

  const dismissOnboarding = useCallback(() => {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
      window.dispatchEvent(new Event("arch-onboarding-change"));
    } catch {
      // ignore storage errors
    }
  }, []);

  const showOnboarding = useCallback(() => {
    try {
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
      window.dispatchEvent(new Event("arch-onboarding-change"));
    } catch {
      // ignore storage errors
    }
  }, []);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const [traceOpen, setTraceOpen] = useState(false);
  const [traceQuery, setTraceQuery] = useState("");
  const [activePath, setActivePath] = useState<ArchitecturePathResponse | null>(null);
  const [traceNoPath, setTraceNoPath] = useState(false);
  const [revMenuOpen, setRevMenuOpen] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [edgeGeometries, setEdgeGeometries] = useState<EdgeGeometry[]>([]);

  const symbolKey = JSON.stringify([graph.repositoryId, symbolRef,
    moduleQuery.trim(), symbolCategory, focusModuleId ?? null, symbolCursor ?? null]);
  const symbolReady = useFixture || loadedSymbolKey === symbolKey;

  const visibleNodes = useMemo(() => {
    const enabledSet = new Set(enabledLayers);
    const neighborIds = new Set<string>();
    if (selectedOnly && selectedNodeId) {
      neighborIds.add(selectedNodeId);
      for (const edge of graph.edges) {
        if (edge.from === selectedNodeId) neighborIds.add(edge.to);
        if (edge.to === selectedNodeId) neighborIds.add(edge.from);
      }
    }

    if (depth === "symbols" && (!symbolReady || graphError || (!useFixture && graph.depth !== "symbols"))) return [];
    return graph.nodes.filter((node) => {
      if (depth !== "symbols" && !enabledSet.has(node.layer)) return false;
      if (depth === "symbols" && (!inSymbolCategory(node, symbolCategory) ||
        (moduleQuery.trim() && !node.name.toLowerCase().includes(moduleQuery.trim().toLowerCase()) &&
          !node.path.toLowerCase().includes(moduleQuery.trim().toLowerCase())))) return false;
      if (selectedOnly && selectedNodeId && !neighborIds.has(node.id)) return false;
      return true;
    });
  }, [depth, enabledLayers, graph.depth, graph.edges, graph.nodes, graphError, moduleQuery, selectedNodeId, selectedOnly, symbolCategory, symbolReady, useFixture]);

  const connectedNodeRoles = useMemo(() => {
    const roles = new Map<string, "dependsOn" | "usedBy" | "both">();
    if (!selectedNodeId) return roles;
    for (const edge of graph.edges) {
      if (edge.from === selectedNodeId && edge.to !== selectedNodeId) {
        const prev = roles.get(edge.to);
        roles.set(edge.to, prev === "usedBy" || prev === "both" ? "both" : "dependsOn");
      }
      if (edge.to === selectedNodeId && edge.from !== selectedNodeId) {
        const prev = roles.get(edge.from);
        roles.set(edge.from, prev === "dependsOn" || prev === "both" ? "both" : "usedBy");
      }
    }
    return roles;
  }, [graph.edges, selectedNodeId]);

  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const visibleEdges = useMemo(
    () =>
      graph.edges.filter(
        (edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to),
      ),
    [graph.edges, visibleNodeIds],
  );

  const matchingNodeIds = useMemo(() => {
    const q = moduleQuery.trim().toLowerCase();
    if (!q) return null;
    return new Set(
      visibleNodes
        .filter((n) => n.name.toLowerCase().includes(q) || n.path.toLowerCase().includes(q))
        .map((n) => n.id),
    );
  }, [moduleQuery, visibleNodes]);

  // Measure node borders relative to stageRef for exact border-to-border SVG edges
  const recomputeEdges = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    const scale = zoom || 1;

    const geometries: EdgeGeometry[] = [];
    for (const edge of visibleEdges) {
      const fromEl = nodeRefs.current[edge.from];
      const toEl = nodeRefs.current[edge.to];
      if (!fromEl || !toEl) continue;

      const fromRect = fromEl.getBoundingClientRect();
      const toRect = toEl.getBoundingClientRect();

      const fromCx = (fromRect.left - stageRect.left + fromRect.width / 2) / scale;
      const fromCy = (fromRect.top - stageRect.top + fromRect.height / 2) / scale;
      const fromTop = (fromRect.top - stageRect.top) / scale;
      const fromBottom = (fromRect.bottom - stageRect.top) / scale;
      const fromLeft = (fromRect.left - stageRect.left) / scale;
      const fromRight = (fromRect.right - stageRect.left) / scale;

      const toCx = (toRect.left - stageRect.left + toRect.width / 2) / scale;
      const toCy = (toRect.top - stageRect.top + toRect.height / 2) / scale;
      const toTop = (toRect.top - stageRect.top) / scale;
      const toBottom = (toRect.bottom - stageRect.top) / scale;
      const toLeft = (toRect.left - stageRect.left) / scale;
      const toRight = (toRect.right - stageRect.left) / scale;

      const sameBand = Math.abs(fromCy - toCy) < 28;
      let d: string;
      if (sameBand) {
        const goRight = toCx >= fromCx;
        const x1 = goRight ? fromRight : fromLeft;
        const x2 = goRight ? toLeft : toRight;
        d = `M ${x1} ${fromCy} L ${x2} ${toCy}`;
      } else {
        const goDown = toCy >= fromCy;
        const x1 = fromCx;
        const y1 = goDown ? fromBottom : fromTop;
        const x2 = toCx;
        const y2 = goDown ? toTop : toBottom;
        const dy = Math.max(24, Math.abs(y2 - y1) * 0.45) * (goDown ? 1 : -1);
        d = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
      }

      const inPath = activePath ? activePath.edgeIds.includes(edge.id) : false;
      const touchesSelected =
        Boolean(selectedNodeId) &&
        (edge.from === selectedNodeId || edge.to === selectedNodeId);
      const active = activePath ? inPath : touchesSelected;
      const selected = selectedEdgeId === edge.id;
      const dimmed = activePath
        ? !inPath
        : Boolean(selectedNodeId) && !touchesSelected && !selected;

      geometries.push({
        id: edge.id,
        d,
        isHorizontal: sameBand,
        active,
        selected,
        inferred: edge.confidence === "inferred",
        dimmed,
        edge,
      });
    }
    setEdgeGeometries(geometries);
  }, [activePath, selectedEdgeId, selectedNodeId, visibleEdges, zoom]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => recomputeEdges());
    window.addEventListener("resize", recomputeEdges);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", recomputeEdges);
    };
  }, [recomputeEdges, sidebarCollapsed, tabletInspectorOpen, desktopInspectorOpen, onboardingDismissed]);

  const fitToView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  // Keyboard shortcuts for graph & zoom
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setGlobalSearchOpen(true);
        return;
      }

      if (event.key === "Escape") {
        if (traceOpen) {
          setTraceOpen(false);
          return;
        }
        if (selectedEdgeId) {
          setSelectedEdgeId(null);
          return;
        }
        setTabletInspectorOpen(false);
        setMobileInspectorOpen(false);
        return;
      }

      if (isTyping) return;

      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))));
      } else if (event.key === "-") {
        event.preventDefault();
        setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))));
      } else if (event.key === "0") {
        event.preventDefault();
        fitToView();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fitToView, selectedEdgeId, traceOpen]);

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph.nodes, selectedNodeId],
  );
  const selectedEdge = useMemo(
    () => graph.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [graph.edges, selectedEdgeId],
  );

  const moduleDetail = useMemo(() => {
    if (!selectedNode) return null;
    if (useFixture && STITCH_ARCH_FIXTURE_MODULE_DETAILS[selectedNode.id]) {
      return STITCH_ARCH_FIXTURE_MODULE_DETAILS[selectedNode.id]!;
    }
    if (!useFixture && liveModuleDetail && liveModuleDetail.id === selectedNode.id) {
      return liveModuleDetail;
    }
    return synthesizeModuleDetail(selectedNode, graph.edges, graph.nodes);
  }, [graph.edges, graph.nodes, liveModuleDetail, selectedNode, useFixture]);

  const edgeDetail = useMemo(() => {
    if (!selectedEdge) return null;
    if (useFixture && STITCH_ARCH_FIXTURE_EDGE_DETAILS[selectedEdge.id]) {
      return STITCH_ARCH_FIXTURE_EDGE_DETAILS[selectedEdge.id]!;
    }
    if (!useFixture && liveEdgeDetail && liveEdgeDetail.id === selectedEdge.id) {
      return liveEdgeDetail;
    }
    return synthesizeEdgeDetail(selectedEdge, graph.nodes);
  }, [graph.nodes, liveEdgeDetail, selectedEdge, useFixture]);

  // Fetch live module/edge details and sync URL when not in fixture mode
  useEffect(() => {
    if (useFixture) return;
    const sp = new URLSearchParams();
    if (workspaceId) sp.set("workspace", workspaceId);
    sp.set("repo", graph.repo);
    if (graph.ref) sp.set("ref", graph.ref);
    if (depth !== "modules") sp.set("depth", depth);
    if (selectedNodeId) sp.set("selected", selectedNodeId);
    if (selectedEdgeId) sp.set("edge", selectedEdgeId);
    if (selectedOnly) sp.set("only", "1");
    if (moduleQuery.trim()) sp.set("q", moduleQuery.trim());
    window.history.replaceState(null, "", `/dashboard/architecture?${sp.toString()}`);
  }, [
    depth,
    graph.ref,
    graph.repo,
    moduleQuery,
    selectedEdgeId,
    selectedNodeId,
    selectedOnly,
    useFixture,
    workspaceId,
  ]);

  useEffect(() => {
    if (useFixture || !selectedNodeId || depth !== "modules") return;
    const controller = new AbortController();
    fetch(
      `/api/repositories/${encodeURIComponent(graph.repositoryId)}/modules/${encodeURIComponent(selectedNodeId)}?ref=${encodeURIComponent(graph.ref)}`,
      { signal: controller.signal },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ArchitectureModuleDetailResponse | null) => {
        if (data) setLiveModuleDetail(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [depth, graph.ref, graph.repositoryId, selectedNodeId, useFixture]);

  useEffect(() => {
    if (useFixture || !selectedEdgeId || depth !== "modules") return;
    const controller = new AbortController();
    fetch(
      `/api/repositories/${encodeURIComponent(graph.repositoryId)}/edges/${encodeURIComponent(selectedEdgeId)}?ref=${encodeURIComponent(graph.ref)}`,
      { signal: controller.signal },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ArchitectureEdgeDetailResponse | null) => {
        if (data) setLiveEdgeDetail(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [depth, graph.ref, graph.repositoryId, selectedEdgeId, useFixture]);

  const reloadGraph = useCallback(
    async (
      nextDepth: ArchitectureDepth, nextRef: string,
      options: { query?: string; category?: SymbolCategory; cursor?: string; key?: string; controller?: AbortController } = {},
    ) => {
      if (useFixture) return;
      graphRequestRef.current?.abort();
      const controller = options.controller ?? new AbortController();
      graphRequestRef.current = controller;
      setIsGraphLoading(true);
      setGraphError(null);
      setSelectedEdgeId(null);
      setActivePath(null);
      setTraceNoPath(false);
      try {
        const sp = new URLSearchParams({ ref: nextRef, depth: nextDepth, limit: "40" });
        if (focusModuleId) sp.set("focus", focusModuleId);
        if (nextDepth === "symbols") {
          if (options.query) sp.set("q", options.query);
          if (options.category && options.category !== "all") sp.append("layers", options.category);
          if (options.cursor) sp.set("cursor", options.cursor);
        }
        const res = await fetch(
          `/api/repositories/${encodeURIComponent(graph.repositoryId)}/architecture?${sp}`,
          { signal: controller.signal },
        );
        const payload = await res.json();
        if (controller.signal.aborted || graphRequestRef.current !== controller) return;
        if (!res.ok) {
          setGraphError(payload?.error?.message ?? "Unable to load the architecture graph.");
          if (options.key) setLoadedSymbolKey(options.key);
          return;
        }
        const next = payload as ArchitectureGraphResponse;
        setGraph(next);
        setSymbolRef(next.commit ?? next.ref);
        if (nextDepth === "modules") setLoadedSymbolKey(null);
        if (options.key) setLoadedSymbolKey(options.key);
        setSelectedNodeId((current) => next.nodes.some((n) => n.id === current)
          ? current : (next.nodes[0]?.id ?? ""));
      } catch {
        if (!controller.signal.aborted && graphRequestRef.current === controller) {
          setGraphError("Network error while loading the architecture graph. Try again.");
          if (options.key) setLoadedSymbolKey(options.key);
        }
      } finally {
        if (graphRequestRef.current === controller) setIsGraphLoading(false);
      }
    },
    [focusModuleId, graph.repositoryId, useFixture],
  );

  useEffect(() => {
    if (depth !== "symbols" || useFixture) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void reloadGraph("symbols", symbolRef, {
        query: moduleQuery.trim(), category: symbolCategory, cursor: symbolCursor,
        key: symbolKey, controller,
      });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [depth, moduleQuery, reloadGraph, symbolCategory, symbolCursor, symbolKey, symbolRef, useFixture]);

  useEffect(() => () => graphRequestRef.current?.abort(), []);

  function toggleLayer(layer: ArchitectureLayer) {
    setEnabledLayers((curr) => {
      if (curr.includes(layer)) {
        if (curr.length === 1) return curr;
        return curr.filter((l) => l !== layer);
      }
      return [...curr, layer];
    });
  }

  function handleSelectNode(nodeId: string) {
    if (depth === "modules") setFocusModuleId(nodeId);
    setSelectedNodeId(nodeId);
    setSelectedEdgeId(null);
    setDesktopInspectorOpen(true);
    setMobileInspectorOpen(true);
    setTabletInspectorOpen(true);
  }

  function handleSelectEdge(edgeId: string) {
    setSelectedEdgeId(edgeId);
    setDesktopInspectorOpen(true);
    setMobileInspectorOpen(true);
    setTabletInspectorOpen(true);
  }

  const repoShortName = graph.repo.split("/")[1] ?? graph.repo;

  const mobileMenuButton = (
    <button
      type="button"
      aria-label="Open navigation"
      onClick={() => setMobileSidebarOpen(true)}
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#5D5C70] transition-colors hover:bg-[#F0EFF6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] lg:hidden"
    >
      <Menu aria-hidden="true" className="h-5 w-5" />
    </button>
  );

  const tabletInspectorToggle = (
    <button
      type="button"
      onClick={() => setTabletInspectorOpen((c) => !c)}
      className="hidden items-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-white px-2 py-1 text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#F7F7FA] md:inline-flex lg:hidden"
    >
      <PanelRight aria-hidden="true" className="h-3.5 w-3.5" />
      <span>Inspector</span>
    </button>
  );

  const sidebarRepos = repositories.map((r) => ({ id: r.id, fullName: r.fullName }));

  return (
    <div
      className={`dashboard-page flex min-h-screen bg-[#F7F7FA] text-[#14131F] ${fontClassName}`}
    >
      <DashboardSidebar
        user={user}
        repositories={sidebarRepos}
        selectedRepository={
          sidebarRepos.find((r) => r.fullName === graph.repo) ??
          sidebarRepos[0] ?? { id: graph.repositoryId, fullName: graph.repo }
        }
        workspaces={workspaces}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={
          workspaceId
            ? `/dashboard/architecture?workspace=${encodeURIComponent(workspaceId)}`
            : "/dashboard/architecture"
        }
        activeItem="architecture"
        workspaceName={workspaceName}
        workspaceId={workspaceId}
        isDemoWorkspace={false}
        evolutionHref={`/dashboard/evolution?workspace=${encodeURIComponent(workspaceId ?? "")}&repo=${encodeURIComponent(graph.repo)}`}
        onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(repo) =>
          router.push(
            `/dashboard/architecture?repo=${encodeURIComponent(repo.fullName)}${workspaceId ? `&workspace=${encodeURIComponent(workspaceId)}` : ""}`,
          )
        }
      />

      <div
        className={`flex min-w-0 flex-1 flex-col transition-[padding] duration-200 ${
          sidebarCollapsed ? "lg:pl-[76px]" : "lg:pl-[300px]"
        }`}
      >
        <DashboardHeader
          user={user}
          workspaceName={workspaceName}
          subBreadcrumb={repoShortName}
          pageTitle="Architecture"
          onOpenSearch={() => setGlobalSearchOpen(true)}
          mobileMenuButton={mobileMenuButton}
          rightUtilityExtra={tabletInspectorToggle}
          compactSearch
        />

        <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-2.5 px-4 py-3 sm:px-6 lg:px-8">
          {/* 3.1 Grouped architecture toolbar (hidden <768px, md:flex) */}
          <section
            aria-label="Architecture controls"
            className="dash-card hidden shrink-0 flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 md:flex"
          >
            {/* Group 1: Repository context & Graph depth */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={revMenuOpen}
                  title={
                    graph.indexedAt
                      ? `Indexed snapshot (${new Date(graph.indexedAt).toLocaleString()})`
                      : "Branch and commit snapshot"
                  }
                  onClick={() => setRevMenuOpen((c) => !c)}
                  className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#E5E3EE] bg-[#F5F2FF] px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F] transition-colors hover:border-[#C7CBF7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
                >
                  <GitBranch aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
                  <span>
                    {graph.ref} · {graph.commit ? graph.commit.slice(0, 7) : "unindexed"}
                  </span>
                  <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
                </button>
                {revMenuOpen ? (
                  <div className="absolute left-0 top-full z-40 mt-1.5 w-60 rounded-[12px] border border-[#E5E3EE] bg-white p-1.5 shadow-lg">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
                      Indexed snapshots
                    </p>
                    {revisions.length ? (
                      revisions.map((rev) => {
                        const targetRef = rev.branch ?? rev.commitSha;
                        const isCurrent =
                          rev.commitSha === graph.commit || targetRef === graph.ref;
                        return (
                          <button
                            key={rev.id}
                            type="button"
                            onClick={() => {
                              setRevMenuOpen(false);
                              if (!useFixture) {
                                setSymbolCursor(undefined);
                                setSymbolPages([]);
                                if (depth === "symbols") setSymbolRef(rev.commitSha);
                                else void reloadGraph(depth, rev.commitSha);
                              }
                            }}
                            className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left font-rt-mono text-xs transition-colors ${
                              isCurrent
                                ? "bg-[#EEF0FF] text-[#2A2FC9]"
                                : "text-[#14131F] hover:bg-[#F7F7FA]"
                            }`}
                          >
                            <span className="truncate">{rev.branch ?? "HEAD"}</span>
                            <span className="text-[#5D5C70]">{rev.commitSha.slice(0, 7)}</span>
                          </button>
                        );
                      })
                    ) : (
                      <p className="px-2 py-2 text-xs text-[#5D5C70]">No other revisions stored.</p>
                    )}
                  </div>
                ) : null}
              </div>

              <span aria-hidden="true" className="h-4 w-px bg-[#E5E3EE]" />

              <div
                role="tablist"
                aria-label="Graph view mode"
                className="flex items-center gap-0.5 rounded-[8px] border border-[#E5E3EE] bg-[#EFECF9] p-0.5"
              >
                {(
                  [
                    {
                      id: "modules" as const,
                      label: "Modules",
                      title: "Explore the major architectural groups and how they depend on each other.",
                    },
                    {
                      id: "symbols" as const,
                      label: "Symbols",
                      title: "Explore individual functions, classes, components, and other code elements and their relationships.",
                    },
                  ] as const
                ).map((tab) => {
                  const active = depth === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      title={tab.title}
                      onClick={() => {
                        setDepth(tab.id);
                        setSymbolCursor(undefined);
                        setSymbolPages([]);
                        if (tab.id === "modules") void reloadGraph("modules", symbolRef);
                      }}
                      className={`rounded-[6px] px-2.5 py-0.5 text-[12px] leading-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                        active
                          ? "bg-white text-[#14131F] shadow-[0_1px_2px_rgba(20,19,31,0.06)]"
                          : "text-[#5D5C70] hover:text-[#14131F]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Group 2: Layer & focus filters */}
            <div className="flex flex-wrap items-center gap-1">
              {depth === "symbols" ? (
                <><select aria-label="Symbol category" value={symbolCategory}
                  onChange={(event) => {
                    setSymbolCategory(event.target.value as SymbolCategory);
                    setSymbolCursor(undefined);
                    setSymbolPages([]);
                  }}
                  className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-[12px] text-[#14131F]">
                  {SYMBOL_CATEGORIES.map((category) => (
                    <option key={category} value={category}>{symbolCategoryLabel(category)}</option>
                  ))}
                </select>
                {focusModuleId ? <button type="button"
                  className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-[12px] text-[#2A2FC9]"
                  onClick={() => {
                    setFocusModuleId(undefined);
                    setSymbolCursor(undefined);
                    setSymbolPages([]);
                  }}>Show all repository symbols</button> : null}</>
              ) : ALL_LAYERS.map((layerId) => {
                const meta = LAYER_META[layerId];
                const on = enabledLayers.includes(layerId);
                return (
                  <button
                    key={layerId}
                    type="button"
                    aria-pressed={on}
                    title={meta.description}
                    onClick={() => toggleLayer(layerId)}
                    className={`inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-0.5 text-[12px] leading-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                      on
                        ? "border-[#E5E3EE] bg-white text-[#14131F] hover:border-[#C7CBF7]"
                        : "border-transparent bg-[#F4F3FA] text-[#5D5C70]/60 hover:text-[#5D5C70]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: meta.dotColor,
                        opacity: on ? 1 : 0.35,
                      }}
                    />
                    <span>{meta.shortLabel}</span>
                  </button>
                );
              })}

              <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-[#E5E3EE]" />

              <button
                type="button"
                aria-pressed={selectedOnly}
                title="Show only the selected node and its direct connections"
                onClick={() => setSelectedOnly((c) => !c)}
                className={`rounded-[6px] border px-2 py-0.5 text-[12px] leading-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                  selectedOnly
                    ? "dash-badge-indigo"
                    : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:text-[#14131F]"
                }`}
              >
                Selected only
              </button>
            </div>

            {/* Group 3: Search, Canvas zoom, Compare & Guide */}
            <div className="flex items-center gap-1.5">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5D5C70]"
                />
                <input
                  value={moduleQuery}
                  maxLength={depth === "symbols" ? 160 : undefined}
                  onChange={(e) => {
                    setModuleQuery(e.target.value);
                    setSymbolCursor(undefined);
                    setSymbolPages([]);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && matchingNodeIds && matchingNodeIds.size > 0) {
                      const first = [...matchingNodeIds][0]!;
                      handleSelectNode(first);
                    }
                    if (e.key === "Escape") {
                      setModuleQuery("");
                      setSymbolCursor(undefined);
                      setSymbolPages([]);
                    }
                  }}
                  placeholder={depth === "symbols" ? "Search symbols" : "Search modules"}
                  aria-label={depth === "symbols" ? "Search symbols" : "Search modules"}
                  className="w-[144px] rounded-[6px] border border-[#E5E3EE] bg-white py-0.5 pl-7 pr-2 font-rt-mono text-[12px] leading-[16px] text-[#14131F] outline-none placeholder:text-[#5D5C70]/70 focus:border-[#2A2FC9]"
                />
              </div>

              <div className="flex items-center divide-x divide-[#E5E3EE] rounded-[6px] border border-[#E5E3EE] bg-white">
                <button
                  type="button"
                  aria-label="Zoom out"
                  title="Zoom out (-)"
                  onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
                  className="px-1.5 py-0.5 text-[#5D5C70] hover:text-[#14131F]"
                >
                  <Minus aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  title="Zoom in (+)"
                  onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
                  className="px-1.5 py-0.5 text-[#5D5C70] hover:text-[#14131F]"
                >
                  <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Fit to view"
                  title="Fit to view (0)"
                  onClick={fitToView}
                  className="px-1.5 py-0.5 text-[#5D5C70] hover:text-[#14131F]"
                >
                  <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>

              <button
                type="button"
                disabled={!workspaceId || !graph.repositoryId || revisions.length < 2}
                title={
                  revisions.length < 2
                    ? "Index at least two revisions to compare architecture"
                    : "Compare indexed architecture revisions"
                }
                onClick={() => {
                  if (!workspaceId || !graph.repositoryId) return;
                  router.push(
                    `/dashboard/evolution?workspace=${encodeURIComponent(workspaceId)}&repo=${encodeURIComponent(graph.repositoryId)}&compare=1`,
                  );
                }}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-0.5 text-[12px] leading-[16px] font-medium text-[#5D5C70] transition-colors hover:bg-[#F4F3FA] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <GitCompare aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Compare</span>
              </button>

              <button
                type="button"
                aria-expanded={legendOpen}
                onClick={() => setLegendOpen((c) => !c)}
                title="Open Architecture Guide & Legend"
                className={`inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[12px] leading-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                  legendOpen
                    ? "dash-badge-indigo"
                    : "border-[#E5E3EE] bg-white text-[#14131F] hover:bg-[#F4F3FA]"
                }`}
              >
                <BookOpen aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />
                <span>Guide</span>
              </button>
            </div>
          </section>

          {!onboardingDismissed ? (
            <ArchitectureOnboarding
              onDismiss={dismissOnboarding}
              onOpenLegend={() => setLegendOpen(true)}
            />
          ) : null}

          {loadError ? (
            <div role="alert" className="dash-card border-[#FECACA] bg-[#FEF2F2] px-4 py-2 text-xs text-[#991B1B]">
              {loadError}
            </div>
          ) : null}

          {!bannerDismissed && (graph.indexingStatus !== "READY" || !graph.contentIndexed) ? (
            <div
              role="status"
              className="dash-badge-amber flex shrink-0 items-center justify-between gap-2 rounded-[12px] px-4 py-1 text-[13px] leading-[18px]"
            >
              <span>
                <span className="font-rt-mono">{graph.repo}</span>{" "}
                {graph.indexingStatus !== "READY"
                  ? `is ${graph.indexingStatus.toLowerCase()}. Graph may be incomplete.`
                  : "source content is not indexed yet. Re-index to view source evidence."}
              </span>
              <button
                type="button"
                onClick={() => setBannerDismissed(true)}
                className="text-xs font-medium underline"
              >
                Dismiss
              </button>
            </div>
          ) : null}

          {graphError && (depth !== "symbols" || symbolReady) ? <p role="alert" className="text-sm text-[#991B1B]">{graphError}</p> : null}
          {depth === "symbols" && !symbolReady ? <p role="status" className="text-xs">Searching symbols…</p> : null}
          {depth === "symbols" && symbolReady && graph.depth === "symbols" && !graphError ? (
            <div className="dash-badge-indigo flex shrink-0 items-center justify-between rounded-[12px] px-3 py-1 text-xs">
              <span>
                {graph.nodes.length
                  ? `Showing ${(graph.symbolPagination?.offset ?? 0) + 1}–${(graph.symbolPagination?.offset ?? 0) + graph.nodes.length} of ${graph.totals.nodes} symbols`
                  : "Showing 0 symbols"}
                {graph.symbolPagination?.edgesTruncated ? " · Relationships truncated" : ""}
              </span>
              <div className="flex gap-3">
                {symbolPages.length ? <button type="button" className="underline" onClick={() => {
                  setSymbolCursor(symbolPages[symbolPages.length - 1]);
                  setSymbolPages((pages) => pages.slice(0, -1));
                }}>Previous</button> : null}
                {graph.symbolPagination?.nextCursor ? <button type="button" className="underline" onClick={() => {
                  setSymbolPages((pages) => [...pages, symbolCursor]);
                  setSymbolCursor(graph.symbolPagination?.nextCursor ?? undefined);
                }}>Next</button> : null}
              </div>
            </div>
          ) : null}

          {activePath ? (
            <div
              role="status"
              aria-live="polite"
              className="dash-badge-indigo flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">
                  Path ({activePath.hops} {activePath.hops === 1 ? "hop" : "hops"}):
                </span>
                {activePath.nodeIds.map((nid, idx) => {
                  const node = graph.nodes.find((n) => n.id === nid);
                  return (
                    <span key={nid} className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleSelectNode(nid)}
                        className="rounded bg-white/90 px-1.5 py-0.5 font-rt-mono text-[11px] font-medium text-[#14131F] hover:text-[#2A2FC9]"
                      >
                        {node?.name ?? nid}
                      </button>
                      {idx < activePath.nodeIds.length - 1 ? (
                        <ArrowRight aria-hidden="true" className="h-3 w-3 text-[#2A2FC9]" />
                      ) : null}
                    </span>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setActivePath(null)}
                className="font-medium underline"
              >
                Clear
              </button>
            </div>
          ) : traceNoPath ? (
            <div
              role="status"
              aria-live="polite"
              className="dash-badge-amber flex shrink-0 items-center justify-between rounded-[12px] px-3 py-1 text-xs"
            >
              <span>No directed dependency path found between these nodes.</span>
              <button
                type="button"
                onClick={() => setTraceNoPath(false)}
                className="font-medium underline"
              >
                Dismiss
              </button>
            </div>
          ) : null}

          {/* 2.4 Asymmetric two-column workspace (graph / collapsible inspector) */}
          <div
            className={`grid flex-1 grid-cols-1 items-start gap-4 ${
              desktopInspectorOpen ? "lg:grid-cols-[minmax(0,1fr)_360px]" : "lg:grid-cols-1"
            }`}
          >
            {/* 4.1 Left column: Strata architecture graph */}
            <section className="flex min-w-0 flex-col" aria-label="Architecture graph">
              {depth === "symbols" && !useFixture && graph.depth === "symbols" && symbolReady && !graphError && moduleQuery.trim() ? (
                <SymbolSearchResults
                  query={moduleQuery}
                  repo={graph.repo}
                  refName={graph.ref}
                  workspaceId={workspaceId}
                  nodes={graph.depth === "symbols" ? graph.nodes : []}
                  category={symbolCategory}
                  onSelectNode={handleSelectNode}
                />
              ) : null}
              {/* Desktop / Tablet Strata Viewport (>=768px) */}
              <div
                id="strata-viewport"
                ref={viewportRef}
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.strataBg) {
                    setIsPanning(true);
                    panStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
                  }
                }}
                onMouseMove={(e) => {
                  if (!isPanning || !panStartRef.current) return;
                  setPan({
                    x: panStartRef.current.panX + (e.clientX - panStartRef.current.x),
                    y: panStartRef.current.panY + (e.clientY - panStartRef.current.y),
                  });
                }}
                onMouseUp={() => {
                  setIsPanning(false);
                  panStartRef.current = null;
                }}
                onWheel={(e) => {
                  if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    const delta = e.deltaY < 0 ? 0.08 : -0.08;
                    setZoom((z) => Math.max(0.4, Math.min(2, Number((z + delta).toFixed(2)))));
                  }
                }}
                className={`dash-card relative hidden min-h-[560px] flex-1 flex-col overflow-hidden transition-opacity duration-150 md:flex ${
                  isGraphLoading ? "opacity-60" : "opacity-100"
                }`}
              >
                {/* Mode context pill & collapsed inspector restore button */}
                <div className="pointer-events-none absolute left-3 right-3 top-2.5 z-30 flex items-center justify-between gap-2">
                  <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[#E5E3EE] bg-white/95 px-2.5 py-1 text-[11px] text-[#5D5C70] shadow-xs">
                    <span className="font-semibold text-[#14131F]">
                      {depth === "symbols" ? "Symbols view" : "Modules view"}
                    </span>
                    <span aria-hidden="true" className="text-[#C6C5D8]">·</span>
                    <span className="hidden sm:inline">
                      {depth === "symbols"
                        ? "Individual code elements and their direct calls, imports, and references"
                        : "Logical directory groups and architectural dependencies"}
                    </span>
                    <span className="font-rt-mono text-[10px] text-[#5D5C70]">
                      ({visibleNodes.length} {depth === "symbols" ? "symbols" : "modules"})
                    </span>
                  </div>

                  {!desktopInspectorOpen ? (
                    <button
                      type="button"
                      onClick={() => setDesktopInspectorOpen(true)}
                      className="pointer-events-auto hidden items-center gap-1.5 rounded-full border border-[#C7CBF7] bg-[#EEF0FF] px-3 py-1 text-[11px] font-medium text-[#2A2FC9] shadow-xs transition-colors hover:bg-[#E0E4FF] lg:inline-flex"
                    >
                      <PanelRight aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Open inspector</span>
                    </button>
                  ) : null}
                </div>

                <ArchitectureLegend
                  open={legendOpen}
                  onClose={() => setLegendOpen(false)}
                  onShowOnboarding={showOnboarding}
                />

                {depth === "symbols" && (!symbolReady || graphError) ? null : visibleNodes.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                    <p className="text-[14px] font-semibold text-[#14131F]">
                      {depth === "symbols" && symbolCategory !== "all"
                        ? `No symbols in ${symbolCategoryLabel(symbolCategory)}`
                        : `No ${depth === "symbols" ? "symbols" : "modules"} match the current filters`}
                    </p>
                    <p className="max-w-sm text-[12px] leading-[18px] text-[#5D5C70]">
                      {depth === "symbols"
                        ? "Try enabling more architectural layers, clearing Selected only, or switching back to Modules view."
                        : "Enable one or more layer filters or clear Selected only to view the repository architecture."}
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEnabledLayers([...ALL_LAYERS]);
                          setSelectedOnly(false);
                          setModuleQuery("");
                      setSymbolCursor(undefined);
                      setSymbolPages([]);
                        }}
                        className="rounded-[8px] border border-[#E5E3EE] bg-white px-3 py-1.5 text-xs font-medium text-[#14131F] hover:bg-[#F4F3FA]"
                      >
                        Reset filters
                      </button>
                      {depth === "symbols" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setDepth("modules");
                            void reloadGraph("modules", symbolRef);
                          }}
                          className="rounded-[8px] bg-[#2A2FC9] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2226CA]"
                        >
                          Switch to Modules
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 overflow-auto">
                    <div
                      id="strata-stage"
                      ref={stageRef}
                      style={{
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                        transformOrigin: "top left",
                      }}
                      className="relative min-h-[516px] w-full min-w-[700px] pt-11"
                    >
                      <div className="flex min-h-[472px] flex-col">
                        {[...BANDS, { id: "Unassigned" as const, label: "Unclassified", bandClass: "strata-band-b" }].map((band, bandIdx) => {
                          const bandEnabled = depth === "symbols" || enabledLayers.includes(band.id);
                          const bandNodes = visibleNodes.filter((n) => band.id === "Unassigned"
                            ? n.layer === "Unassigned" : n.layer === band.id);
                          if (!bandNodes.length && (depth !== "symbols" || symbolCategory !== "all") &&
                            (depth === "symbols" || band.id === "Unassigned")) return null;
                          return (
                            <div
                              key={band.id}
                              data-layer-row={band.id}
                              data-strata-bg="true"
                              className={`grid min-h-[118px] flex-1 grid-cols-[88px_1fr] items-center gap-4 px-4 py-3 ${band.bandClass} ${
                                bandIdx < 3 ? "border-b border-[#E5E3EE]/60" : ""
                              } ${bandEnabled ? "opacity-100" : "opacity-30"} transition-opacity duration-200`}
                            >
                            <div className="flex items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: LAYER_DOT_COLOR[band.id] }}
                              />
                              <span className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                                {band.label}
                              </span>
                            </div>

                            <div
                              data-strata-bg="true"
                              className={`relative z-30 flex flex-wrap items-center justify-center ${
                                band.id === "API" ? "gap-10" : "gap-6"
                              }`}
                            >
                              {!bandNodes.length && depth === "symbols" ? (
                                <span className="text-xs text-[#5D5C70]">No symbols on this page</span>
                              ) : null}
                              {bandNodes.map((node) => {
                                const isSelected = node.id === selectedNodeId;
                                const relationRole = connectedNodeRoles.get(node.id);
                                const isConnected = Boolean(relationRole);
                                const isSearchMismatch = Boolean(
                                  matchingNodeIds && !matchingNodeIds.has(node.id),
                                );
                                const isPathMismatch = Boolean(
                                  activePath && !activePath.nodeIds.includes(node.id),
                                );
                                const isUnrelatedToSelected =
                                  Boolean(selectedNodeId) &&
                                  !isSelected &&
                                  !isConnected &&
                                  !matchingNodeIds &&
                                  !activePath;
                                const isDimmed =
                                  isSearchMismatch || isPathMismatch || isUnrelatedToSelected;
                                const layerMeta = LAYER_META[node.layer];

                                return (
                                  <button
                                    key={node.id}
                                    ref={(el) => {
                                      nodeRefs.current[node.id] = el;
                                    }}
                                    type="button"
                                    onClick={() => handleSelectNode(node.id)}
                                    onMouseEnter={() => setHoveredNodeId(node.id)}
                                    onMouseLeave={() => setHoveredNodeId(null)}
                                    aria-label={`${node.name}, ${layerMeta.label} layer, ${
                                      depth === "symbols"
                                        ? formatSymbolKind(node.kind)
                                        : `${node.fileCount} files`
                                    }`}
                                    aria-pressed={isSelected}
                                    title={`${node.path} · ${
                                      depth === "symbols"
                                        ? formatSymbolKind(node.kind)
                                        : `${node.fileCount} files`
                                    }`}
                                    className={`strata-node min-w-[168px] max-w-[230px] px-3.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                                      isSelected
                                        ? "strata-node-selected"
                                        : isConnected
                                          ? "border-[#A5ACFA] bg-[#F8F8FF]/70"
                                          : ""
                                    } ${node.inferred ? "border-dashed" : ""} ${
                                      isDimmed ? "opacity-35 hover:opacity-80" : "opacity-100"
                                    }`}
                                  >
                                    <span className="flex items-center justify-between gap-2">
                                      <span
                                        className={`truncate font-rt-mono text-[12px] leading-[16px] font-semibold ${
                                          isSelected ? "text-[#2A2FC9]" : "text-[#14131F]"
                                        }`}
                                      >
                                        {node.name}
                                      </span>
                                      <span
                                        aria-hidden="true"
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: layerMeta.dotColor }}
                                      />
                                    </span>
                                    <span className="mt-0.5 flex items-center justify-between gap-2 text-[11px] leading-[16px] text-[#5D5C70]">
                                      <span className="truncate">
                                        {depth === "symbols"
                                          ? `${formatSymbolKind(node.kind)} · ${layerMeta.label}`
                                          : `${node.fileCount} ${node.fileCount === 1 ? "file" : "files"} · ${layerMeta.label}`}
                                      </span>
                                      {relationRole ? (
                                        <span className="shrink-0 rounded bg-[#EEF0FF] px-1 py-0 text-[9px] font-semibold uppercase tracking-[0.04em] text-[#2A2FC9]">
                                          {relationRole === "dependsOn"
                                            ? "dep"
                                            : relationRole === "usedBy"
                                              ? "caller"
                                              : "linked"}
                                        </span>
                                      ) : null}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* SVG edge overlay */}
                    <svg
                      id="strata-edges-svg"
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 z-20 h-full w-full overflow-visible"
                    >
                      <defs>
                        <marker
                          id="arrow-indigo"
                          viewBox="0 0 10 10"
                          refX="9"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto-start-reverse"
                        >
                          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#2A2FC9" />
                        </marker>
                        <marker
                          id="arrow-muted"
                          viewBox="0 0 10 10"
                          refX="9"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto-start-reverse"
                        >
                          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#9A98B2" />
                        </marker>
                        <marker
                          id="arrow-selected"
                          viewBox="0 0 10 10"
                          refX="9"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto-start-reverse"
                        >
                          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#14131F" />
                        </marker>
                      </defs>

                      {edgeGeometries.map((g) => {
                        const isHovered = hoveredEdgeId === g.id;
                        const stroke = g.selected
                          ? "#14131F"
                          : g.active || isHovered
                            ? "#2A2FC9"
                            : "#9A98B2";
                        const baseWidth = g.selected ? 2.2 : g.active ? 1.85 : 1.35;
                        const strokeWidth = isHovered ? baseWidth + 0.65 : baseWidth;
                        const opacity = isHovered
                          ? 1
                          : g.dimmed
                            ? 0.22
                            : g.selected
                              ? 1
                              : g.active
                                ? 0.94
                                : 0.72;
                        const markerEnd = g.selected
                          ? "url(#arrow-selected)"
                          : g.active || isHovered
                            ? "url(#arrow-indigo)"
                            : "url(#arrow-muted)";

                        return (
                          <g key={g.id}>
                            {/* 2px canvas-colored halo so crossing edges separate cleanly */}
                            <path
                              d={g.d}
                              fill="none"
                              stroke="#F7F7FA"
                              strokeWidth={strokeWidth + 2}
                              strokeLinecap="round"
                              opacity={g.dimmed && !isHovered ? 0.2 : 0.85}
                            />
                            <path
                              d={g.d}
                              fill="none"
                              stroke={stroke}
                              strokeWidth={strokeWidth}
                              strokeDasharray={g.inferred ? "5 4" : undefined}
                              opacity={opacity}
                              markerEnd={markerEnd}
                            />
                            <path
                              d={g.d}
                              fill="none"
                              stroke="transparent"
                              strokeWidth={14}
                              className="strata-edge-hit pointer-events-auto cursor-pointer"
                              onMouseEnter={() => setHoveredEdgeId(g.id)}
                              onMouseLeave={() => setHoveredEdgeId(null)}
                              onClick={() => handleSelectEdge(g.id)}
                            />
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                  </div>
                )}

                {/* Bottom legend & live hover bar */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#E5E3EE] bg-white px-4 py-1.5 text-[12px] leading-[17px] text-[#5D5C70]">
                  <div className="flex flex-wrap items-center gap-3.5">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-[2px] w-4 bg-[#2A2FC9]" />
                      <span>Verified</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-[2px] w-4 border-t-2 border-dashed border-[#2A2FC9]" />
                      <span>Inferred</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setLegendOpen((c) => !c)}
                      className="text-[11px] font-medium text-[#2A2FC9] hover:underline"
                    >
                      {legendOpen ? "Hide legend" : "Colors & line types"}
                    </button>
                  </div>
                  <span className="truncate font-rt-mono text-[11px] leading-[16px] font-medium text-[#14131F]">
                    {hoveredEdgeId
                      ? (() => {
                          const edge = graph.edges.find((e) => e.id === hoveredEdgeId);
                          if (!edge) return "";
                          const fromName =
                            graph.nodes.find((n) => n.id === edge.from)?.name ?? edge.from;
                          const toName =
                            graph.nodes.find((n) => n.id === edge.to)?.name ?? edge.to;
                          return `${fromName} → ${toName} · ${getEdgeTypeLabel(edge.type)} (${edge.count}) · Click to inspect`;
                        })()
                      : hoveredNodeId
                        ? (() => {
                            const node = graph.nodes.find((n) => n.id === hoveredNodeId);
                            if (!node) return "";
                            return `${node.path} · ${
                              depth === "symbols"
                                ? formatSymbolKind(node.kind)
                                : `${node.fileCount} ${node.fileCount === 1 ? "file" : "files"}`
                            }`;
                          })()
                        : "Click any node or connecting line to inspect evidence"}
                  </span>
                </div>
              </div>

              {/* Mobile list (<768px) */}
              <div className="dash-card divide-y divide-[#E5E3EE] overflow-hidden md:hidden">
                {[...BANDS, { id: "Unassigned" as const, label: "Unclassified", bandClass: "strata-band-b" }].map((band) => {
                  const bandNodes = visibleNodes.filter((n) => band.id === "Unassigned"
                    ? n.layer === "Unassigned" : n.layer === band.id);
                  if (!bandNodes.length && (depth !== "symbols" || symbolCategory !== "all")) return null;
                  return (
                    <div key={band.id}>
                      <div className="bg-[#F5F2FF] px-4 py-1 text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                        {band.label}
                      </div>
                      <div className="divide-y divide-[#E5E3EE]">
                        {!bandNodes.length ? <p className="px-4 py-2 text-xs text-[#5D5C70]">No symbols on this page</p> : null}
                        {bandNodes.map((node) => (
                          <button
                            key={node.id}
                            type="button"
                            onClick={() => handleSelectNode(node.id)}
                            className="flex w-full items-center justify-between px-4 py-2 text-left hover:bg-[#FAF9FD]"
                          >
                            <span className="font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F]">
                              {node.name}
                            </span>
                            <span className="text-[12px] leading-[18px] text-[#5D5C70]">
                              {depth === "symbols"
                                ? formatSymbolKind(node.kind)
                                : `${node.fileCount} ${node.fileCount === 1 ? "file" : "files"}`}{" "}
                              · {LAYER_META[node.layer].label}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 4.2 Right column: contextual Architecture Inspector */}
            <aside
              id="architecture-inspector"
              aria-label="Architecture inspector"
              className={`dash-card flex flex-col gap-4 overflow-y-auto p-4 lg:sticky lg:top-3 lg:max-h-[calc(100vh-24px)] ${
                desktopInspectorOpen ? "lg:flex" : "lg:hidden"
              } ${
                tabletInspectorOpen
                  ? "fixed right-4 top-[56px] z-40 h-[calc(100vh-72px)] w-[340px] flex md:flex lg:w-auto"
                  : mobileInspectorOpen
                    ? "fixed inset-x-3 bottom-3 top-20 z-40 flex md:hidden lg:static"
                    : "hidden"
              }`}
            >
              <ArchitectureInspector
                depth={depth}
                repo={graph.repo}
                workspaceId={workspaceId}
                selectedNode={selectedNode}
                selectedEdge={selectedEdge}
                moduleDetail={moduleDetail}
                edgeDetail={edgeDetail}
                allNodes={graph.nodes}
                allEdges={graph.edges}
                aiEnabled={aiEnabled}
                repositoryExcluded={repositoryExcluded}
                traceOpen={traceOpen}
                traceQuery={traceQuery}
                onTraceQueryChange={setTraceQuery}
                onToggleTrace={() => setTraceOpen((c) => !c)}
                onCloseTrace={() => setTraceOpen(false)}
                onRunTrace={(targetId) => {
                  const path = findShortestPath(selectedNodeId, targetId, graph.edges);
                  setActivePath(path);
                  setTraceNoPath(!path);
                  setTraceOpen(false);
                }}
                onSelectNode={handleSelectNode}
                onClearEdge={() => setSelectedEdgeId(null)}
                onCloseInspector={() => {
                  setDesktopInspectorOpen(false);
                  setTabletInspectorOpen(false);
                  setMobileInspectorOpen(false);
                }}
                activePath={activePath}
                onClearPath={() => setActivePath(null)}
              />
            </aside>
          </div>
        </main>
      </div>

      <DashboardSearchDialog
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onChoose={(selection) => {
          const repo = repositories.find((r) => r.id === selection.repositoryId);
          if (repo) {
            router.push(`/dashboard/search?repo=${encodeURIComponent(repo.fullName)}`);
          }
          setGlobalSearchOpen(false);
        }}
        repositoryResults={repositories}
        investigationResults={[]}
        symbolResults={[]}
      />
    </div>
  );
}
