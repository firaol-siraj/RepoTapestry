"use client";

import Link from "next/link";
import type { ArchitectureGraphNode } from "@/lib/architecture/types";
import { inSymbolCategory, type SymbolCategory } from "@/lib/architecture/symbol-categories";

export function SymbolSearchResults({
  query,
  repo,
  refName,
  workspaceId,
  nodes,
  category,
  onSelectNode,
}: {
  query: string;
  repo: string;
  refName: string;
  workspaceId?: string;
  nodes: readonly ArchitectureGraphNode[];
  category: SymbolCategory;
  onSelectNode: (id: string) => void;
}) {
  const term = query.trim();
  if (!term) return null;
  const groups = new Map<string, ArchitectureGraphNode[]>();
  for (const node of nodes) {
    if (!inSymbolCategory(node, category)) continue;
    const group = groups.get(node.path) ?? [];
    group.push(node);
    groups.set(node.path, group);
  }
  return (
    <section aria-label="Symbol search results" className="dash-card mb-3 max-h-64 overflow-y-auto p-3 text-xs text-[#14131F]">
      {groups.size === 0 ? <p>No symbols match this search.</p> : (
        <ul className="space-y-2">
          {[...groups].map(([path, symbols]) => (
            <li key={path}>
              <p className="font-rt-mono font-medium">{repo} / {path}</p>
              <ul className="mt-1 space-y-1">
                {symbols.map((node) => {
                  const params = new URLSearchParams({
                    q: term, scope: "symbols", repo, file: path, branch: refName,
                  });
                  if (node.startLine != null) params.set("line", String(node.startLine));
                  if (workspaceId) params.set("workspace", workspaceId);
                  const match = node.name.toLowerCase().indexOf(term.toLowerCase());
                  return (
                    <li key={node.id} className="flex items-center gap-2">
                      <button type="button" onClick={() => onSelectNode(node.id)}
                        className="text-[#2A2FC9] underline">Select in graph</button>
                      <Link href={`/dashboard/search?${params}`}
                        className="min-w-0 truncate font-rt-mono text-[#2A2FC9] hover:underline">
                        {node.startLine != null ? `Line ${node.startLine} · ` : ""}
                        {match < 0 ? node.name : <>
                          {node.name.slice(0, match)}
                          <span className="code-match-highlight">{node.name.slice(match, match + term.length)}</span>
                          {node.name.slice(match + term.length)}
                        </>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
