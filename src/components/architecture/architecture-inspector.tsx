"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  FolderOpen,
  Route,
  Sparkles,
  X,
} from "lucide-react";
import {
  describeModuleRole,
  describeSymbolRole,
  formatSymbolKind,
  getEdgeTypeDescription,
  getEdgeTypeLabel,
  LAYER_META,
} from "@/components/architecture/architecture-constants";
import type {
  ArchitectureDepth,
  ArchitectureEdgeDetailResponse,
  ArchitectureGraphEdge,
  ArchitectureGraphNode,
  ArchitectureModuleDetailResponse,
  ArchitecturePathResponse,
  ArchitectureSnippetLine,
} from "@/lib/architecture/types";

interface ArchitectureInspectorProps {
  depth: ArchitectureDepth;
  repo: string;
  workspaceId?: string;
  selectedNode: ArchitectureGraphNode | null;
  selectedEdge: ArchitectureGraphEdge | null;
  moduleDetail: ArchitectureModuleDetailResponse | null;
  edgeDetail: ArchitectureEdgeDetailResponse | null;
  allNodes: readonly ArchitectureGraphNode[];
  allEdges: readonly ArchitectureGraphEdge[];
  aiEnabled: boolean;
  repositoryExcluded: boolean;
  traceOpen: boolean;
  traceQuery: string;
  onTraceQueryChange: (q: string) => void;
  onToggleTrace: () => void;
  onCloseTrace: () => void;
  onRunTrace: (targetNodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onClearEdge: () => void;
  onCloseInspector: () => void;
  activePath: ArchitecturePathResponse | null;
  onClearPath: () => void;
}

function renderSnippetTokens(text: string) {
  const tokens = text.split(
    /(\b(?:const|await|let|var|function|return|import|from|export|async)\b|'[^']*'|"[^"]*"|\.[A-Za-z_][A-Za-z0-9_]*)/g,
  );
  return tokens.map((part, idx) => {
    if (
      /^(const|await|let|var|function|return|import|from|export|async)$/.test(part)
    ) {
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

function SnippetBlock({
  snippet,
}: {
  snippet: readonly ArchitectureSnippetLine[];
}) {
  if (!snippet.length) return null;
  return (
    <div className="overflow-x-auto rounded-[10px] border border-[#E5E3EE] bg-[#FAF9FD] font-rt-mono text-[11px] leading-[1.6]">
      {snippet.map((line) => (
        <div
          key={line.n}
          className={`grid grid-cols-[26px_1fr] gap-2 px-2 py-0.5 ${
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
  );
}

export function ArchitectureInspector({
  depth,
  repo,
  workspaceId,
  selectedNode,
  selectedEdge,
  moduleDetail,
  edgeDetail,
  allNodes,
  allEdges,
  aiEnabled,
  repositoryExcluded,
  traceOpen,
  traceQuery,
  onTraceQueryChange,
  onToggleTrace,
  onCloseTrace,
  onRunTrace,
  onSelectNode,
  onClearEdge,
  onCloseInspector,
}: ArchitectureInspectorProps) {
  const [aiMenuOpen, setAiMenuOpen] = useState(false);

  const buildAskHref = (prompt: string) =>
    `/dashboard/investigations?workspace=${encodeURIComponent(workspaceId ?? "")}&repo=${encodeURIComponent(repo)}&q=${encodeURIComponent(prompt)}`;

  // 1. Edge / Relationship Inspector
  if (selectedEdge && edgeDetail) {
    const edgeLabel = getEdgeTypeLabel(edgeDetail.type);
    const edgeDesc = getEdgeTypeDescription(edgeDetail.type);

    return (
      <div id="inspector-edge-view" className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between border-b border-[#E5E3EE] pb-2.5">
          <div>
            <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
              Relationship
            </span>
            <h2 className="text-[15px] leading-[20px] font-semibold text-[#14131F]">
              {edgeLabel}
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClearEdge}
              className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-[11px] font-medium text-[#2A2FC9] hover:bg-[#FAF9FD]"
            >
              Back to node
            </button>
            <button
              type="button"
              aria-label="Close inspector"
              onClick={onCloseInspector}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[#5D5C70] hover:bg-[#F4F3FA] hover:text-[#14131F]"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="rounded-[10px] border border-[#E5E3EE] bg-[#FAF9FD] p-2.5">
          <div className="flex flex-wrap items-center gap-1.5 font-rt-mono text-[12px] font-medium text-[#14131F]">
            <button
              type="button"
              onClick={() => onSelectNode(edgeDetail.from.id)}
              className="rounded bg-white px-1.5 py-0.5 border border-[#E5E3EE] hover:border-[#2A2FC9] hover:text-[#2A2FC9]"
            >
              {edgeDetail.from.name}
            </button>
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
            <button
              type="button"
              onClick={() => onSelectNode(edgeDetail.to.id)}
              className="rounded bg-white px-1.5 py-0.5 border border-[#E5E3EE] hover:border-[#2A2FC9] hover:text-[#2A2FC9]"
            >
              {edgeDetail.to.name}
            </button>
          </div>
          <p className="mt-1.5 text-[12px] leading-[17px] text-[#5D5C70]">{edgeDesc}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                edgeDetail.confidence === "verified"
                  ? "dash-badge-ready"
                  : "dash-badge-amber"
              }`}
            >
              {edgeDetail.confidence === "verified" ? "Verified" : "Inferred"}
            </span>
            <span className="rounded-full border border-[#E5E3EE] bg-white px-2 py-0.5 font-rt-mono text-[11px] text-[#5D5C70]">
              {edgeDetail.type} · {edgeDetail.count}{" "}
              {edgeDetail.count === 1 ? "reference" : "references"}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
            Source Evidence
          </h3>
          {edgeDetail.evidence.length ? (
            edgeDetail.evidence.map((ev) => (
              <div
                key={`${ev.path}:${ev.startLine}`}
                className="flex flex-col gap-1.5 rounded-[10px] border border-[#E5E3EE] bg-white p-2.5"
              >
                <p className="truncate font-rt-mono text-[11px] font-medium text-[#14131F]">
                  {ev.path}
                  {ev.startLine ? `:${ev.startLine}` : ""}
                </p>
                <SnippetBlock snippet={ev.snippet} />
                {ev.unavailableReason ? (
                  <p className="text-[11px] text-[#5D5C70]">{ev.unavailableReason}</p>
                ) : null}
                <Link
                  href={`/dashboard/search?repo=${encodeURIComponent(repo)}&file=${encodeURIComponent(ev.path)}${ev.startLine ? `&line=${ev.startLine}` : ""}`}
                  className="inline-flex items-center justify-center gap-1 rounded-[8px] bg-[#2A2FC9] px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#2226CA]"
                >
                  <Code2 aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Open evidence in source</span>
                </Link>
              </div>
            ))
          ) : (
            <p className="rounded-[10px] border border-[#E5E3EE] bg-[#FAF9FD] px-3 py-2 text-[12px] text-[#5D5C70]">
              Detailed line-level evidence is not cached for this relationship. Inspect the source module to view imports and calls.
            </p>
          )}
        </div>
      </div>
    );
  }

  // Empty state
  if (!selectedNode || !moduleDetail) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
        <p className="text-[13px] font-medium text-[#14131F]">
          No {depth === "symbols" ? "symbol" : "module"} selected
        </p>
        <p className="max-w-[240px] text-[12px] leading-[17px] text-[#5D5C70]">
          Click any node or connecting line on the graph to inspect its role, dependencies, and source evidence.
        </p>
      </div>
    );
  }

  const layerMeta = LAYER_META[selectedNode.layer];
  const isSymbolMode = depth === "symbols";

  // Build grouped relationships for Symbols mode
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const outgoingEdges = allEdges.filter((e) => e.from === selectedNode.id);
  const incomingEdges = allEdges.filter((e) => e.to === selectedNode.id);

  const symbolRelationshipGroups: Array<{
    title: string;
    subtitle: string;
    items: Array<{ id: string; name: string; type: string }>;
  }> = [];

  if (isSymbolMode) {
    const groupByType = (
      edges: readonly ArchitectureGraphEdge[],
      direction: "out" | "in",
      edgeType: string,
      title: string,
      subtitle: string,
    ) => {
      const matching = edges.filter((e) => e.type === edgeType);
      if (!matching.length) return;
      const items = matching.map((e) => {
        const targetId = direction === "out" ? e.to : e.from;
        const targetNode = nodeMap.get(targetId);
        return {
          id: targetId,
          name: targetNode?.name ?? targetId,
          type: e.type,
        };
      });
      symbolRelationshipGroups.push({ title, subtitle, items });
    };

    groupByType(outgoingEdges, "out", "CALLS", "Calls", "Symbols invoked by this symbol.");
    groupByType(incomingEdges, "in", "CALLS", "Called by", "Symbols that invoke this symbol.");
    groupByType(outgoingEdges, "out", "IMPORTS", "Imports", "Symbols imported here.");
    groupByType(incomingEdges, "in", "IMPORTS", "Imported by", "Symbols that import this.");
    groupByType(outgoingEdges, "out", "REFERENCES", "References", "Types or symbols referenced here.");
    groupByType(incomingEdges, "in", "REFERENCES", "Referenced by", "Symbols that reference this.");
    groupByType(outgoingEdges, "out", "EXPORTS", "Exports", "Symbols re-exported here.");
    groupByType(outgoingEdges, "out", "DEPENDS_ON", "Depends on", "Direct dependencies.");
    groupByType(incomingEdges, "in", "DEPENDS_ON", "Used by", "Direct dependents.");
  }

  const openSourceHref = moduleDetail.evidence.path
    ? `/dashboard/search?repo=${encodeURIComponent(repo)}&file=${encodeURIComponent(moduleDetail.evidence.path)}${moduleDetail.evidence.line ? `&line=${moduleDetail.evidence.line}` : ""}`
    : isSymbolMode
      ? `/dashboard/search?repo=${encodeURIComponent(repo)}&file=${encodeURIComponent(selectedNode.path)}`
      : `/dashboard/search?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(selectedNode.path)}`;

  const aiPrompts = isSymbolMode
    ? [
        {
          label: "What does this symbol do?",
          query: `What does ${selectedNode.name} (${selectedNode.path}) do?`,
        },
        {
          label: "Who calls this symbol?",
          query: `Who calls or references ${selectedNode.name} in ${selectedNode.path}?`,
        },
        {
          label: "What is the impact of changing it?",
          query: `What is the impact of changing ${selectedNode.name} (${selectedNode.path})?`,
        },
      ]
    : [
        {
          label: "What is this module responsible for?",
          query: `What is the ${moduleDetail.name} module (${moduleDetail.path}) responsible for?`,
        },
        {
          label: "Why does it depend on these modules?",
          query: `Why does ${moduleDetail.name} depend on ${
            moduleDetail.dependsOn.length
              ? moduleDetail.dependsOn.map((d) => d.name).join(", ")
              : "its dependencies"
          }?`,
        },
        {
          label: "What could break if it changes?",
          query: `What could break if ${moduleDetail.name} (${moduleDetail.path}) changes?`,
        },
      ];

  return (
    <div id="inspector-module-view" className="flex flex-col gap-3.5">
      {/* 1. Identity */}
      <div className="flex flex-col gap-1.5 border-b border-[#E5E3EE] pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded border border-[#E5E3EE] bg-[#FAF9FD] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[#5D5C70]">
                {isSymbolMode ? formatSymbolKind(selectedNode.kind) : "Module"}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${layerMeta.badgeClass}`}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: layerMeta.dotColor }}
                />
                {layerMeta.label}
              </span>
            </div>
            <h2 className="mt-1.5 break-words font-rt-mono text-[15px] leading-[21px] font-semibold tracking-[-0.1px] text-[#14131F]">
              {selectedNode.name}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close inspector"
            onClick={onCloseInspector}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[#5D5C70] hover:bg-[#F4F3FA] hover:text-[#14131F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#5D5C70]">
          <span className="inline-flex items-center gap-1 font-rt-mono">
            {isSymbolMode ? (
              <FileCode2 aria-hidden="true" className="h-3 w-3 shrink-0" />
            ) : (
              <FolderOpen aria-hidden="true" className="h-3 w-3 shrink-0" />
            )}
            <span className="break-all">{selectedNode.path}</span>
          </span>
          {!isSymbolMode ? (
            <span>
              · {selectedNode.fileCount}{" "}
              {selectedNode.fileCount === 1 ? "file" : "files"}
            </span>
          ) : null}
        </div>
      </div>

      {/* 2. Role / Description */}
      <div className="rounded-[10px] border border-[#E5E3EE] bg-[#FAF9FD] px-3 py-2">
        <p className="text-[12px] leading-[17px] text-[#14131F]">
          {isSymbolMode ? describeSymbolRole(selectedNode) : describeModuleRole(selectedNode)}
        </p>
      </div>

      {/* 3. Connections / Relationships */}
      {isSymbolMode ? (
        <div className="flex flex-col gap-2.5 border-b border-[#E5E3EE] pb-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
            Relationships
          </h3>
          {symbolRelationshipGroups.length ? (
            symbolRelationshipGroups.map((group) => (
              <div key={group.title} className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-[#14131F]">
                    {group.title}
                  </span>
                  <span className="font-rt-mono text-[11px] text-[#5D5C70]">
                    {group.items.length}
                  </span>
                </div>
                <p className="text-[11px] text-[#5D5C70]">{group.subtitle}</p>
                <div className="mt-0.5 flex flex-wrap gap-1.5">
                  {group.items.map((item) => (
                    <button
                      key={`${group.title}:${item.id}`}
                      type="button"
                      onClick={() => onSelectNode(item.id)}
                      className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-0.5 font-rt-mono text-[11px] font-medium text-[#14131F] transition-colors hover:border-[#2A2FC9] hover:bg-[#EEF0FF] hover:text-[#2A2FC9]"
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p className="text-[12px] text-[#5D5C70]">
              No direct symbol relationships in the current graph view.
            </p>
          )}
        </div>
      ) : (
        <>
          {/* Used by */}
          <div className="flex flex-col gap-1.5 border-b border-[#E5E3EE] pb-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
                Used by
              </h3>
              <span className="rounded-full bg-[#F0EFF6] px-1.5 py-0.5 font-rt-mono text-[10px] font-medium text-[#5D5C70]">
                {moduleDetail.usedBy.length}
              </span>
            </div>
            <p className="text-[11px] leading-[15px] text-[#5D5C70]">
              These modules rely on functionality from this module.
            </p>
            {moduleDetail.usedBy.length ? (
              <div className="flex flex-wrap gap-1.5">
                {moduleDetail.usedBy.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="rounded-[6px] bg-[#EFECF9] px-2 py-0.5 font-rt-mono text-[11px] font-medium text-[#14131F] transition-colors hover:bg-[#E5E3EE]"
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[12px] text-[#5D5C70]">No upstream dependents in view.</p>
            )}
          </div>

          {/* Depends on */}
          <div className="flex flex-col gap-1.5 border-b border-[#E5E3EE] pb-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
                Depends on
              </h3>
              <span className="rounded-full bg-[#F0EFF6] px-1.5 py-0.5 font-rt-mono text-[10px] font-medium text-[#5D5C70]">
                {moduleDetail.dependsOn.length}
              </span>
            </div>
            <p className="text-[11px] leading-[15px] text-[#5D5C70]">
              This module uses functionality from the following modules.
            </p>
            {moduleDetail.dependsOn.length ? (
              <div className="flex flex-wrap gap-1.5">
                {moduleDetail.dependsOn.map((dep, idx) => (
                  <button
                    key={dep.id}
                    type="button"
                    onClick={() => onSelectNode(dep.id)}
                    className={`inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 font-rt-mono text-[11px] font-medium transition-colors ${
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
              <p className="text-[12px] text-[#5D5C70]">No downstream dependencies.</p>
            )}
          </div>

          {/* 4. Files */}
          <div className="flex items-center justify-between gap-2 border-b border-[#E5E3EE] pb-3">
            <div className="min-w-0">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
                Files
              </h3>
              <p className="mt-0.5 truncate font-rt-mono text-[11px] text-[#14131F]">
                {moduleDetail.fileCount}{" "}
                {moduleDetail.fileCount === 1 ? "file" : "files"} in {moduleDetail.path}
              </p>
            </div>
            <Link
              href={`/dashboard/search?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(moduleDetail.path)}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-[11px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
            >
              <span>Browse files</span>
              <ChevronRight aria-hidden="true" className="h-3 w-3 text-[#5D5C70]" />
            </Link>
          </div>
        </>
      )}

      {/* 5. Why this connects / Source Evidence */}
      {!isSymbolMode ? (
        <div id="why-connects-card" className="flex flex-col gap-1.5">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
            Why this connects
          </h3>
          {moduleDetail.evidence.path ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="truncate font-rt-mono text-[11px] font-medium text-[#5D5C70]">
                  {moduleDetail.evidence.path}
                  {moduleDetail.evidence.line ? ` · line ${moduleDetail.evidence.line}` : ""}
                </p>
              </div>
              <SnippetBlock snippet={moduleDetail.evidence.snippet} />
            </>
          ) : (
            <p className="rounded-[10px] border border-[#E5E3EE] bg-[#FAF9FD] px-3 py-2 text-[11px] leading-[16px] text-[#5D5C70]">
              {moduleDetail.evidence.unavailableReason ??
                "Evidence location unavailable. Re-index to see source evidence."}
            </p>
          )}
        </div>
      ) : null}

      {/* 6. Actions */}
      <div className="flex flex-col gap-2 border-t border-[#E5E3EE] pt-3">
        <Link
          href={openSourceHref}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-[10px] bg-[#2A2FC9] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#2226CA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
        >
          <Code2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Open source</span>
        </Link>

        <div className="relative grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onToggleTrace}
            className="inline-flex items-center justify-center gap-1 rounded-[10px] border border-[#E5E3EE] bg-white px-2 py-1.5 text-[12px] font-medium text-[#14131F] transition-colors hover:bg-[#F7F7FA]"
          >
            <Route aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Trace path</span>
          </button>

          {aiEnabled && !repositoryExcluded ? (
            <button
              type="button"
              aria-expanded={aiMenuOpen}
              onClick={() => setAiMenuOpen((c) => !c)}
              className="inline-flex items-center justify-center gap-1 rounded-[10px] border border-[#E5E3EE] bg-white px-2 py-1.5 text-[12px] font-medium text-[#14131F] transition-colors hover:bg-[#F7F7FA]"
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />
              <span>Ask AI</span>
              <ChevronDown aria-hidden="true" className="h-3 w-3 text-[#5D5C70]" />
            </button>
          ) : (
            <button
              type="button"
              disabled
              title={
                !aiEnabled
                  ? "AI Investigations are turned off for this workspace"
                  : "This repository is excluded from AI Investigations"
              }
              className="inline-flex cursor-not-allowed items-center justify-center gap-1 rounded-[10px] border border-[#E5E3EE] bg-white px-2 py-1.5 text-[12px] font-medium text-[#14131F] opacity-50"
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{repositoryExcluded ? "AI excluded" : "AI paused"}</span>
            </button>
          )}

          {traceOpen ? (
            <div className="absolute bottom-full left-0 z-40 mb-2 w-64 rounded-[12px] border border-[#E5E3EE] bg-white p-2.5 shadow-xl">
              <div className="flex items-center justify-between pb-1">
                <span className="text-[12px] font-semibold text-[#14131F]">
                  Trace dependency path to...
                </span>
                <button
                  type="button"
                  onClick={onCloseTrace}
                  className="text-[#5D5C70] hover:text-[#14131F]"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="pb-1.5 text-[11px] text-[#5D5C70]">
                Find the shortest directed path from{" "}
                <span className="font-rt-mono text-[#14131F]">{selectedNode.name}</span>.
              </p>
              <input
                value={traceQuery}
                onChange={(e) => onTraceQueryChange(e.target.value)}
                placeholder={`Filter target ${isSymbolMode ? "symbol" : "module"}...`}
                className="w-full rounded-md border border-[#E5E3EE] bg-[#F7F7FA] px-2 py-1 font-rt-mono text-xs outline-none focus:border-[#2A2FC9]"
              />
              <ul className="mt-1.5 max-h-40 overflow-y-auto">
                {allNodes
                  .filter(
                    (n) =>
                      n.id !== selectedNode.id &&
                      n.name.toLowerCase().includes(traceQuery.trim().toLowerCase()),
                  )
                  .map((target) => (
                    <li key={target.id}>
                      <button
                        type="button"
                        onClick={() => onRunTrace(target.id)}
                        className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left font-rt-mono text-xs text-[#14131F] hover:bg-[#EEF0FF]"
                      >
                        <span className="truncate">{target.name}</span>
                        <ArrowRight aria-hidden="true" className="h-3 w-3 shrink-0 text-[#5D5C70]" />
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
        </div>

        {aiMenuOpen && aiEnabled && !repositoryExcluded ? (
          <div className="flex flex-col gap-1 rounded-[10px] border border-[#C7CBF7] bg-[#FAF9FD] p-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
              Investigate with AI
            </span>
            {aiPrompts.map((prompt) => (
              <Link
                key={prompt.label}
                href={buildAskHref(prompt.query)}
                className="flex items-center justify-between gap-2 rounded-[6px] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#14131F] border border-[#E5E3EE] transition-colors hover:border-[#2A2FC9] hover:text-[#2A2FC9]"
              >
                <span>{prompt.label}</span>
                <ArrowRight aria-hidden="true" className="h-3 w-3 shrink-0 text-[#5D5C70]" />
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
