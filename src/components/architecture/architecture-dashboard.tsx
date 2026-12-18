"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ChevronDown,
  Code2,
  GitBranch,
  GitCompare,
  Maximize2,
  Menu,
  Minus,
  PanelRight,
  Plus,
  Route,
  Search,
  Sparkles,
  X,
} from "lucide-react";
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

function renderSnippetTokens(text: string) {
  const tokens = text.split(/(\b(?:const|await|let|var|function|return|import|from|export|async)\b|'[^']*'|"[^"]*"|\.[A-Za-z_][A-Za-z0-9_]*)/g);
  return tokens.map((part, idx) => {
    if (/^(const|await|let|var|function|return|import|from|export|async)$/.test(part)) {
      return (
        <span key={idx} className="code-kw">
          {part}
        </span>
      );
    }
    if (part.startsWith("'") || part.startsWith('"')) {
      return (
        <span key={idx} className="code-str">
          {part}
        </span>
      );
    }
    if (part.startsWith(".")) {
      return (
        <span key={idx} className="code-fn">
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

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
  const [symbolsLimit, setSymbolsLimit] = useState(40);
  const [enabledLayers, setEnabledLayers] = useState<BandLayer[]>([
    "UI",
    "API",
    "Service",
    "Data",
  ]);
  const [selectedOnly, setSelectedOnly] = useState(initialOnly);
  const [moduleQuery, setModuleQuery] = useState(initialModuleQuery);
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
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [tabletInspectorOpen, setTabletInspectorOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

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

    return graph.nodes.filter((node) => {
      if (!enabledSet.has(node.bandLayer)) return false;
      if (selectedOnly && selectedNodeId && !neighborIds.has(node.id)) return false;
      return true;
    });
  }, [enabledLayers, graph.edges, graph.nodes, selectedNodeId, selectedOnly]);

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
  }, [recomputeEdges, sidebarCollapsed, tabletInspectorOpen]);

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
    async (nextDepth: ArchitectureDepth, nextRef: string, nextLimit: number) => {
      if (useFixture) return;
      setIsGraphLoading(true);
      try {
        const sp = new URLSearchParams({
          ref: nextRef,
          depth: nextDepth,
          limit: String(nextLimit),
        });
        if (selectedNodeId) sp.set("focus", selectedNodeId);
        const res = await fetch(
          `/api/repositories/${encodeURIComponent(graph.repositoryId)}/architecture?${sp.toString()}`,
        );
        if (res.ok) {
          const next = (await res.json()) as ArchitectureGraphResponse;
          setGraph(next);
        }
      } finally {
        setIsGraphLoading(false);
      }
    },
    [graph.repositoryId, selectedNodeId, useFixture],
  );

  function toggleLayer(layer: BandLayer) {
    setEnabledLayers((curr) => {
      if (curr.includes(layer)) {
        if (curr.length === 1) return curr;
        return curr.filter((l) => l !== layer);
      }
      return [...curr, layer];
    });
  }

  function handleSelectNode(nodeId: string) {
    setSelectedNodeId(nodeId);
    setSelectedEdgeId(null);
    setMobileInspectorOpen(true);
    setTabletInspectorOpen(true);
  }

  function handleSelectEdge(edgeId: string) {
    setSelectedEdgeId(edgeId);
    setMobileInspectorOpen(true);
    setTabletInspectorOpen(true);
  }

  const repoShortName = graph.repo.split("/")[1] ?? graph.repo;
  const openSourceHref = moduleDetail?.evidence.path
    ? `/dashboard/search?repo=${encodeURIComponent(graph.repo)}&file=${encodeURIComponent(moduleDetail.evidence.path)}${moduleDetail.evidence.line ? `&line=${moduleDetail.evidence.line}` : ""}`
    : `/dashboard/search?repo=${encodeURIComponent(graph.repo)}&path=${encodeURIComponent(moduleDetail?.path ?? "")}`;

  const askHref = `/dashboard/investigations?workspace=${encodeURIComponent(workspaceId ?? "")}&repo=${encodeURIComponent(graph.repo)}&q=${encodeURIComponent(`Explain ${moduleDetail?.name ?? graph.repo} (${moduleDetail?.evidence.path ?? moduleDetail?.path ?? ""}${moduleDetail?.evidence.line ? `:${moduleDetail.evidence.line}` : ""}).`)}`;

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
      className={`dashboard-page flex min-h-screen bg-[#F7F7FA] text-[#14131F] lg:h-screen lg:overflow-hidden ${fontClassName}`}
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
        settingsHref="/dashboard#workspace-settings"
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
        className={`flex min-w-0 flex-1 flex-col transition-[padding] duration-200 lg:h-screen lg:overflow-hidden ${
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

        <main className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col gap-2 px-4 py-2 sm:px-6 lg:overflow-hidden lg:px-8">
          {/* 3.1 Unified toolbar (hidden <768px, md:flex) */}
          <section
            aria-label="Architecture controls"
            className="dash-card hidden shrink-0 items-center justify-between gap-2 px-2 py-1 md:flex"
          >
            {/* Left group */}
            <div className="flex items-center gap-2">
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={revMenuOpen}
                  onClick={() => setRevMenuOpen((c) => !c)}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[#E5E3EE] bg-[#F5F2FF] px-2 py-0.5 font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F] hover:border-[#C7CBF7]"
                >
                  <GitBranch aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
                  <span>
                    {graph.ref} · {graph.commit ? graph.commit.slice(0, 7) : "unindexed"}
                  </span>
                  <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
                </button>
                {revMenuOpen ? (
                  <div className="absolute left-0 top-full z-40 mt-1.5 w-56 rounded-[12px] border border-[#E5E3EE] bg-white p-1.5 shadow-lg">
                    {revisions.length ? (
                      revisions.map((rev) => (
                        <button
                          key={rev.id}
                          type="button"
                          onClick={() => setRevMenuOpen(false)}
                          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left font-rt-mono text-xs text-[#14131F] hover:bg-[#F7F7FA]"
                        >
                          <span>{rev.branch ?? "HEAD"}</span>
                          <span className="text-[#5D5C70]">{rev.commitSha.slice(0, 7)}</span>
                        </button>
                      ))
                    ) : (
                      <p className="px-2 py-2 text-xs text-[#5D5C70]">No other revisions stored.</p>
                    )}
                  </div>
                ) : null}
              </div>

              <span aria-hidden="true" className="h-4 w-px bg-[#C6C5D8]" />

              <div
                role="tablist"
                aria-label="Graph depth"
                className="flex items-center gap-0.5 rounded-[12px] border border-[#E5E3EE] bg-[#EFECF9] p-0.5"
              >
                {(["modules", "symbols"] as const).map((tab) => {
                  const active = depth === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setDepth(tab);
                        void reloadGraph(tab, graph.ref, symbolsLimit);
                      }}
                      className={`rounded-[6px] px-2 py-0.5 text-[12px] leading-[16px] font-medium capitalize transition-colors ${
                        active
                          ? "bg-white text-[#14131F] shadow-[0_1px_2px_rgba(20,19,31,0.06)]"
                          : "text-[#5D5C70] hover:text-[#14131F]"
                      }`}
                    >
                      {tab}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Center group */}
            <div className="flex items-center gap-1">
              {BANDS.map((band) => {
                const on = enabledLayers.includes(band.id);
                return (
                  <button
                    key={band.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleLayer(band.id)}
                    className={`inline-flex items-center gap-1 rounded-[6px] border border-[#E5E3EE] bg-white px-1.5 py-0.5 text-[12px] leading-[16px] font-medium transition-colors ${
                      on ? "text-[#14131F]" : "text-[#5D5C70]/60"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: LAYER_DOT_COLOR[band.id],
                        opacity: on ? 1 : 0.45,
                      }}
                    />
                    <span>{band.id}</span>
                  </button>
                );
              })}

              <span aria-hidden="true" className="mx-1 h-4 w-px bg-[#C6C5D8]" />

              <button
                type="button"
                aria-pressed={selectedOnly}
                onClick={() => setSelectedOnly((c) => !c)}
                className={`rounded-[6px] border px-2 py-0.5 text-[12px] leading-[16px] font-medium transition-colors ${
                  selectedOnly
                    ? "dash-badge-indigo"
                    : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:text-[#14131F]"
                }`}
              >
                Selected only
              </button>
            </div>

            {/* Right group */}
            <div className="flex items-center gap-1">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5D5C70]"
                />
                <input
                  value={moduleQuery}
                  onChange={(e) => setModuleQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && matchingNodeIds && matchingNodeIds.size > 0) {
                      const first = [...matchingNodeIds][0]!;
                      handleSelectNode(first);
                    }
                    if (e.key === "Escape") {
                      setModuleQuery("");
                    }
                  }}
                  placeholder="Search modules"
                  aria-label="Search modules"
                  className="w-[144px] rounded-[6px] border border-[#E5E3EE] bg-white py-0.5 pl-7 pr-2 font-rt-mono text-[12px] leading-[16px] text-[#14131F] outline-none placeholder:text-[#5D5C70]/70 focus:border-[#2A2FC9]"
                />
              </div>

              <div className="flex items-center divide-x divide-[#E5E3EE] rounded-[6px] border border-[#E5E3EE] bg-white">
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
                  className="px-1.5 py-0.5 text-[#5D5C70] hover:text-[#14131F]"
                >
                  <Minus aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
                  className="px-1.5 py-0.5 text-[#5D5C70] hover:text-[#14131F]"
                >
                  <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Fit to view"
                  onClick={fitToView}
                  className="px-1.5 py-0.5 text-[#5D5C70] hover:text-[#14131F]"
                >
                  <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>

              <button
                type="button"
                disabled={!workspaceId || !graph.repositoryId || revisions.length < 2}
                title={revisions.length < 2 ? "Index at least two revisions to compare architecture" : "Compare indexed architecture revisions"}
                onClick={() => {
                  if (!workspaceId || !graph.repositoryId) return;
                  router.push(`/dashboard/evolution?workspace=${encodeURIComponent(workspaceId)}&repo=${encodeURIComponent(graph.repositoryId)}&compare=1`);
                }}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-0.5 text-[12px] leading-[16px] font-medium text-[#5D5C70] transition-colors hover:bg-[#F4F3FA] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <GitCompare aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Compare</span>
              </button>
            </div>
          </section>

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

          {graph.depth === "symbols" && graph.truncated ? (
            <div className="dash-badge-indigo flex shrink-0 items-center justify-between rounded-[12px] px-3 py-1 text-xs">
              <span>
                Showing {graph.nodes.length} of {graph.totals.nodes} symbols
              </span>
              <button
                type="button"
                onClick={() => {
                  const nextLimit = Math.min(200, symbolsLimit + 40);
                  setSymbolsLimit(nextLimit);
                  void reloadGraph("symbols", graph.ref, nextLimit);
                }}
                className="font-medium underline"
              >
                Expand
              </button>
            </div>
          ) : null}

          {activePath ? (
            <div
              role="status"
              aria-live="polite"
              className="dash-badge-indigo flex shrink-0 items-center justify-between rounded-[12px] px-3 py-1 text-xs"
            >
              <span>
                Dependency path: <strong className="font-rt-mono">{activePath.hops}</strong>{" "}
                {activePath.hops === 1 ? "hop" : "hops"}
              </span>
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
              <span>No dependency path found</span>
              <button
                type="button"
                onClick={() => setTraceNoPath(false)}
                className="font-medium underline"
              >
                Dismiss
              </button>
            </div>
          ) : null}

          {/* 2.4 Asymmetric two-column workspace (70% graph / 30% inspector) */}
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[70fr_30fr]">
            {/* 4.1 Left column: Strata architecture graph (~70%) */}
            <section className="flex min-h-0 min-w-0 flex-col lg:h-full" aria-label="Architecture graph">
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
                className={`dash-card relative hidden min-h-0 flex-1 flex-col overflow-hidden transition-opacity duration-150 md:flex ${
                  isGraphLoading ? "opacity-60" : "opacity-100"
                }`}
              >
                <div
                  id="strata-stage"
                  ref={stageRef}
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: "top left",
                  }}
                  className="relative h-full w-full min-w-[700px] flex-1"
                >
                  <div className="grid h-full grid-rows-4">
                    {BANDS.map((band, bandIdx) => {
                      const bandEnabled = enabledLayers.includes(band.id);
                      const bandNodes = visibleNodes.filter((n) => n.bandLayer === band.id);
                      return (
                        <div
                          key={band.id}
                          data-layer-row={band.id}
                          data-strata-bg="true"
                          className={`grid grid-cols-[88px_1fr] items-center gap-4 px-4 ${band.bandClass} ${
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
                              band.id === "API" ? "gap-12" : "gap-8"
                            }`}
                          >
                            {bandNodes.map((node) => {
                              const isSelected = node.id === selectedNodeId;
                              const isDimmed =
                                (matchingNodeIds && !matchingNodeIds.has(node.id)) ||
                                (activePath && !activePath.nodeIds.includes(node.id));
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
                                  aria-label={`${node.name}, ${node.layer} layer, ${node.fileCount} files`}
                                  aria-pressed={isSelected}
                                  title={`${node.path} · ${node.fileCount} files`}
                                  className={`strata-node min-w-[164px] px-4 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                                    isSelected ? "strata-node-selected" : ""
                                  } ${node.inferred ? "border-dashed" : ""} ${
                                    isDimmed ? "opacity-30" : "opacity-100"
                                  }`}
                                >
                                  <span className="flex items-center justify-between gap-2">
                                    <span
                                      className={`font-rt-mono text-[12px] leading-[16px] font-semibold ${
                                        isSelected ? "text-[#2A2FC9]" : "text-[#14131F]"
                                      }`}
                                    >
                                      {node.name}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="h-2 w-2 shrink-0 rounded-full"
                                      style={{ backgroundColor: LAYER_DOT_COLOR[node.layer] }}
                                    />
                                  </span>
                                  <span className="mt-0.5 block text-[13px] leading-[18px] text-[#5D5C70]">
                                    {node.fileCount} {node.fileCount === 1 ? "file" : "files"} ·{" "}
                                    {node.layer}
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
                      const stroke = g.selected
                        ? "#14131F"
                        : g.active
                          ? "#2A2FC9"
                          : "#9A98B2";
                      const baseWidth = g.selected ? 2.2 : g.active ? 1.75 : 1.35;
                      const strokeWidth = hoveredEdgeId === g.id ? baseWidth + 0.5 : baseWidth;
                      const opacity = g.dimmed ? 0.3 : g.selected ? 1 : g.active ? 0.92 : 0.72;
                      const markerEnd = g.selected
                        ? "url(#arrow-selected)"
                        : g.active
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
                            opacity={g.dimmed ? 0.25 : 0.85}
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

                {/* Bottom legend bar */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#E5E3EE] bg-white px-4 py-1 text-[13px] leading-[18px] text-[#5D5C70]">
                  <div className="flex items-center gap-4">
                    <span className="inline-flex items-center gap-2">
                      <span className="h-[2px] w-5 bg-[#2A2FC9]" />
                      <span>Verified dependency</span>
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-[2px] w-5 border-t-2 border-dashed border-[#2A2FC9]" />
                      <span>Inferred relationship</span>
                    </span>
                  </div>
                  <span className="font-rt-mono text-[12px] leading-[16px] font-medium">
                    {hoveredNodeId
                      ? `${graph.nodes.find((n) => n.id === hoveredNodeId)?.path ?? ""}`
                      : "Click any module or edge to inspect evidence"}
                  </span>
                </div>
              </div>

              {/* Mobile list (<768px) */}
              <div className="dash-card divide-y divide-[#E5E3EE] overflow-hidden md:hidden">
                {BANDS.map((band) => {
                  const bandNodes = visibleNodes.filter((n) => n.bandLayer === band.id);
                  if (!bandNodes.length) return null;
                  return (
                    <div key={band.id}>
                      <div className="bg-[#F5F2FF] px-4 py-1 text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                        {band.label}
                      </div>
                      <div className="divide-y divide-[#E5E3EE]">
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
                            <span className="text-[13px] leading-[18px] text-[#5D5C70]">
                              {node.fileCount} files · {node.layer}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 4.2 Right column: contextual inspector (~30%) */}
            <aside
              id="architecture-inspector"
              aria-label="Module and edge inspector"
              className={`dash-card flex flex-col gap-4 overflow-y-auto p-4 lg:static lg:flex lg:h-full ${
                tabletInspectorOpen
                  ? "fixed right-4 top-[56px] z-40 h-[calc(100vh-72px)] w-[320px] flex md:flex lg:w-auto"
                  : mobileInspectorOpen
                    ? "fixed inset-x-3 bottom-3 top-20 z-40 flex md:hidden lg:static lg:flex"
                    : "hidden lg:flex"
              }`}
            >
              {selectedEdge && edgeDetail ? (
                <div id="inspector-edge-view" className="flex flex-col gap-4">
                  <div className="flex items-center justify-between border-b border-[#E5E3EE] pb-2">
                    <h2 className="text-[16px] leading-[24px] font-semibold text-[#14131F]">
                      Relationship
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSelectedEdgeId(null)}
                      className="text-[12px] leading-[16px] font-medium text-[#2A2FC9] hover:underline"
                    >
                      Back to module
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F]">
                      {edgeDetail.from.name} → {edgeDetail.to.name}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        edgeDetail.confidence === "verified"
                          ? "dash-badge-ready"
                          : "dash-badge-amber"
                      }`}
                    >
                      {edgeDetail.confidence === "verified" ? "Verified" : "Inferred"}
                    </span>
                    <span className="text-[13px] leading-[18px] text-[#5D5C70]">
                      {edgeDetail.type} · {edgeDetail.count}{" "}
                      {edgeDetail.count === 1 ? "reference" : "references"}
                    </span>
                  </div>

                  {edgeDetail.evidence.map((ev) => (
                    <div key={`${ev.path}:${ev.startLine}`} className="flex flex-col gap-1">
                      <p className="font-rt-mono text-[12px] leading-[16px] font-medium text-[#5D5C70]">
                        {ev.path}
                        {ev.startLine ? ` · line ${ev.startLine}` : ""}
                      </p>
                      {ev.snippet.length ? (
                        <div className="overflow-x-auto rounded-[12px] border border-[#E5E3EE] bg-[#FAF9FD] font-rt-mono text-[12px] leading-[1.625]">
                          {ev.snippet.map((line) => (
                            <div
                              key={line.n}
                              className={`grid grid-cols-[24px_1fr] gap-2 px-2 py-0.5 ${
                                line.active ? "code-line-active" : ""
                              }`}
                            >
                              <span className="select-none text-right text-[#5D5C70]">{line.n}</span>
                              <span className="whitespace-pre text-[#14131F]">
                                {renderSnippetTokens(line.text)}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      <Link
                        href={`/dashboard/search?repo=${encodeURIComponent(graph.repo)}&file=${encodeURIComponent(ev.path)}${ev.startLine ? `&line=${ev.startLine}` : ""}`}
                        className="mt-2 inline-flex w-full items-center justify-center gap-1 rounded-[12px] bg-[#2A2FC9] px-2 py-1.5 text-[12px] leading-[16px] font-medium text-white hover:bg-[#2226CA]"
                      >
                        <Code2 aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Open evidence in source</span>
                      </Link>
                    </div>
                  ))}
                </div>
              ) : moduleDetail ? (
                <div id="inspector-module-view" className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1 border-b border-[#E5E3EE] pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-rt-mono text-[16px] leading-[24px] font-semibold tracking-[-0.1px] text-[#14131F]">
                        {moduleDetail.name}
                      </h2>
                      <span className="dash-badge-indigo shrink-0 rounded-full px-2 py-0.5 text-[12px] leading-[16px] font-medium">
                        {moduleDetail.layer}
                      </span>
                    </div>
                    <p className="text-[13px] leading-[18px] text-[#5D5C70]">
                      {moduleDetail.summary}
                    </p>
                  </div>

                  {/* Used by */}
                  <div className="flex flex-col gap-1 border-b border-[#E5E3EE] pb-2">
                    <h3 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                      Used by
                    </h3>
                    {moduleDetail.usedBy.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {moduleDetail.usedBy.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleSelectNode(item.id)}
                            className="rounded-[6px] bg-[#EFECF9] px-2 py-0.5 font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#E5E3EE]"
                          >
                            {item.name}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-[#5D5C70]">No upstream dependents in view.</p>
                    )}
                  </div>

                  {/* Depends on */}
                  <div className="flex flex-col gap-1 border-b border-[#E5E3EE] pb-2">
                    <h3 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                      Depends on
                    </h3>
                    {moduleDetail.dependsOn.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {moduleDetail.dependsOn.map((dep, idx) => (
                          <button
                            key={dep.id}
                            type="button"
                            onClick={() => handleSelectNode(dep.id)}
                            className={`inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 font-rt-mono text-[12px] leading-[16px] font-medium ${
                              idx === 0
                                ? "dash-badge-indigo"
                                : "bg-[#EFECF9] text-[#14131F] hover:bg-[#E5E3EE]"
                            }`}
                          >
                            <span>{dep.name}</span>
                            {dep.confidence === "inferred" ? (
                              <span className="rounded bg-white/80 px-1 text-[10px] font-normal text-[#5D5C70]">
                                inferred
                              </span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-[#5D5C70]">No downstream dependencies.</p>
                    )}
                  </div>

                  {/* Why this connects */}
                  <div id="why-connects-card" className="mt-1 flex flex-col gap-1">
                    <h3 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                      Why this connects
                    </h3>
                    {moduleDetail.evidence.path ? (
                      <>
                        <p className="font-rt-mono text-[12px] leading-[16px] font-medium text-[#5D5C70]">
                          {moduleDetail.evidence.path}
                          {moduleDetail.evidence.line ? ` · line ${moduleDetail.evidence.line}` : ""}
                        </p>
                        {moduleDetail.evidence.snippet.length ? (
                          <div className="overflow-x-auto rounded-[12px] border border-[#E5E3EE] bg-[#FAF9FD] font-rt-mono text-[12px] leading-[1.625]">
                            {moduleDetail.evidence.snippet.map((line) => (
                              <div
                                key={line.n}
                                className={`grid grid-cols-[24px_1fr] gap-2 px-2 py-0.5 ${
                                  line.active ? "code-line-active" : ""
                                }`}
                              >
                                <span className="select-none text-right text-[#5D5C70]">
                                  {line.n}
                                </span>
                                <span className="whitespace-pre text-[#14131F]">
                                  {renderSnippetTokens(line.text)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="rounded-[12px] border border-[#E5E3EE] bg-[#FAF9FD] px-3 py-2 text-xs text-[#5D5C70]">
                        {moduleDetail.evidence.unavailableReason ??
                          "Evidence location unavailable. Re-index to see source evidence."}
                      </p>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-col gap-1.5 pt-1">
                    <Link
                      href={openSourceHref}
                      className="inline-flex w-full items-center justify-center gap-1 rounded-[12px] bg-[#2A2FC9] px-2 py-1.5 text-[12px] leading-[16px] font-medium text-white hover:bg-[#2226CA]"
                    >
                      <Code2 aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Open source</span>
                    </Link>

                    <div className="relative grid grid-cols-2 gap-1.5">
                      {aiEnabled && !repositoryExcluded ? <Link
                        href={askHref}
                        className="inline-flex items-center justify-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-white px-2 py-1.5 text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                      >
                        <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Ask about this</span>
                      </Link> : <button type="button" disabled title={!aiEnabled ? "AI Investigations are turned off for this workspace" : "This repository is excluded from AI Investigations"} className="inline-flex cursor-not-allowed items-center justify-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-white px-2 py-1.5 text-[12px] leading-[16px] font-medium text-[#14131F] opacity-50"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" /><span>{repositoryExcluded ? "Repository excluded" : "AI paused"}</span></button>}
                      <button
                        type="button"
                        onClick={() => setTraceOpen((c) => !c)}
                        className="inline-flex items-center justify-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-white px-2 py-1.5 text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                      >
                        <Route aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Trace path</span>
                      </button>

                      {traceOpen ? (
                        <div className="absolute bottom-full right-0 z-40 mb-2 w-64 rounded-[12px] border border-[#E5E3EE] bg-white p-2 shadow-xl">
                          <div className="flex items-center justify-between px-1 pb-1">
                            <span className="text-xs font-semibold text-[#14131F]">
                              Trace path to...
                            </span>
                            <button
                              type="button"
                              onClick={() => setTraceOpen(false)}
                              className="text-[#5D5C70] hover:text-[#14131F]"
                            >
                              <X aria-hidden="true" className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <input
                            value={traceQuery}
                            onChange={(e) => setTraceQuery(e.target.value)}
                            placeholder="Filter target module..."
                            className="w-full rounded-md border border-[#E5E3EE] bg-[#F7F7FA] px-2 py-1 font-rt-mono text-xs outline-none focus:border-[#2A2FC9]"
                          />
                          <ul className="mt-1.5 max-h-40 overflow-y-auto">
                            {graph.nodes
                              .filter(
                                (n) =>
                                  n.id !== selectedNodeId &&
                                  n.name.toLowerCase().includes(traceQuery.trim().toLowerCase()),
                              )
                              .map((target) => (
                                <li key={target.id}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const path = findShortestPath(
                                        selectedNodeId,
                                        target.id,
                                        graph.edges,
                                      );
                                      setActivePath(path);
                                      setTraceNoPath(!path);
                                      setTraceOpen(false);
                                    }}
                                    className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left font-rt-mono text-xs text-[#14131F] hover:bg-[#EEF0FF]"
                                  >
                                    <span className="truncate">{target.name}</span>
                                    <ArrowRight aria-hidden="true" className="h-3 w-3 text-[#5D5C70]" />
                                  </button>
                                </li>
                              ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#5D5C70]">Select a module or edge to inspect.</p>
              )}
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
