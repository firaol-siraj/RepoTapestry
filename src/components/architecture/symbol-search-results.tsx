"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { parseCodeSearchResponse } from "@/lib/search/response";
import { buildHighlightedCodeSegments } from "@/lib/search/syntax";
import type { CodeSearchResponse } from "@/lib/search/types";
import type { ArchitectureGraphNode } from "@/lib/architecture/types";
import { findSymbolGraphNode, inSymbolCategory, type SymbolCategory } from "@/lib/architecture/symbol-categories";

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
  const key = JSON.stringify([term, repo, refName, workspaceId]);
  const [result, setResult] = useState<{
    key: string;
    data?: CodeSearchResponse;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: term, scope: "symbols", repo });
        if (workspaceId) params.set("workspace", workspaceId);
        if (refName) params.set("branch", refName);
        const res = await fetch(`/api/search?${params}`, { signal: controller.signal });
        const payload = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setResult({ key, error: payload?.error?.message ?? "Unable to search symbols." });
          return;
        }
        setResult({ key, data: parseCodeSearchResponse(payload) });
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult({
          key,
          error: error instanceof Error && error.message === "Invalid search response"
            ? "The search service returned an invalid response."
            : "Network error while searching symbols. Try again.",
        });
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, repo, refName, term, workspaceId]);

  if (!term) return null;
  const current = result?.key === key ? result : null;
  const groups = current?.data?.groups.map((group) => ({
    ...group,
    matches: group.matches.filter((match) => {
      const node = findSymbolGraphNode(nodes, group.path, match.snippet, term);
      return category === "all" || Boolean(node && inSymbolCategory(node, category));
    }),
  })).filter((group) => group.matches.length > 0) ?? [];
  const count = groups.reduce((sum, group) => sum + group.matches.length, 0);
  return (
    <section aria-label="Symbol search results" className="dash-card mb-3 max-h-64 overflow-y-auto p-3 text-xs text-[#14131F]">
      {!current ? <p role="status">Searching symbols…</p> : current.error ? (
        <p role="alert" className="text-[#991B1B]">{current.error}</p>
      ) : current.data ? (
        <>
          <p className="mb-2 font-medium">
            {count} displayed symbols across {groups.length} files
          </p>
          {groups.length === 0 ? <p>{category === "all" ? "No symbols match this search." : "No matching symbols in this category."}</p> : (
            <ul className="space-y-2">
              {groups.map((group) => (
                <li key={`${group.repositoryId}:${group.path}`}>
                  <p className="font-rt-mono font-medium">{group.repo} / {group.path}</p>
                  <ul className="mt-1 space-y-1">
                    {group.matches.map((match) => {
                      const params = new URLSearchParams({
                        q: term, scope: "symbols", repo: group.repo, file: group.path,
                        line: String(match.line), branch: group.branch,
                      });
                      if (workspaceId) params.set("workspace", workspaceId);
                      const node = findSymbolGraphNode(nodes, group.path, match.snippet, term);
                      return (
                        <li key={match.line} className="flex items-center gap-2">
                          {node ? <button type="button" onClick={() => onSelectNode(node.id)}
                            className="text-[#2A2FC9] underline">Select in graph</button> : null}
                          <Link href={`/dashboard/search?${params}`}
                            className="min-w-0 truncate font-rt-mono text-[#2A2FC9] hover:underline">
                            Line {match.line} · {buildHighlightedCodeSegments(match.snippet, match.ranges).map((segment, index) => (
                              <span key={index} className={segment.isMatch ? "code-match-highlight" : undefined}>
                                {segment.text}
                              </span>
                            ))}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
          {current.data.nextCursor ? (
            <Link className="mt-2 inline-block text-[#2A2FC9] underline"
              href={`/dashboard/search?${new URLSearchParams({
                q: term, scope: "symbols", repo, branch: refName,
                ...(workspaceId ? { workspace: workspaceId } : {}),
              })}`}>
              View all results in Code search
            </Link>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
