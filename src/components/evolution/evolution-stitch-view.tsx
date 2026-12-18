"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Command,
  GitBranch,
  GitCompareArrows,
  GitCommitHorizontal,
  Code2,
  Menu,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  DashboardHeader,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import type { DashboardNotification } from "@/components/dashboard/dashboard-data";
import { DashboardSidebar, type DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import type {
  EvolutionCommit,
  EvolutionDiffLine,
  EvolutionLayer,
  EvolutionModule,
  EvolutionPageData,
} from "@/lib/evolution/types";

type TimeRange = "14d" | "30d" | `since:${string}`;
type PageRange = { readonly id: TimeRange; readonly label: string };
type EvolutionSidebarRepository = { readonly id: string; readonly fullName: string };
type EvolutionKeyboardActions = {
  setCommit: (commit: EvolutionCommit) => Promise<void>;
  changeModule: (moduleName: string) => Promise<void>;
  changeRange: (rangeId: TimeRange) => Promise<void>;
  closeCompare: () => void;
};

function rangesForTags(tags: readonly string[]): readonly PageRange[] {
  const newestTag = tags[0];
  return [
    { id: "14d", label: "Last 14 days" },
    { id: "30d", label: "30 days" },
    ...(newestTag ? [{ id: `since:${newestTag}` as const, label: `Since ${newestTag}` }] : []),
  ];
}

function validRange(value: string | undefined, ranges: readonly PageRange[]): TimeRange {
  return ranges.some((item) => item.id === value) ? value as TimeRange : "14d";
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function commitSearchOption(
  row: { sha: string; message: string; authorName: string | null; committedAt: string },
  branch: string,
  tag: string | null = null,
): EvolutionCommit {
  const [message, ...description] = row.message.split(/\r?\n/);
  return {
    sha: row.sha,
    message: tag ? `Tag ${tag}` : message?.trim() || "Commit message unavailable",
    description: description.join(" "),
    summary: null,
    summaryKind: "UNAVAILABLE",
    authorName: row.authorName ?? (tag ? "Release tag" : "Author unavailable"),
    authorLogin: null,
    committedAt: row.committedAt,
    branch,
    tag,
    files: [],
    modules: [],
    additions: 0,
    deletions: 0,
    filesChangedCount: 0,
    dependencies: [],
    dependencyStatus: "UNAVAILABLE",
    symbolStatus: "UNAVAILABLE",
    symbols: [],
    diff: null,
    impacts: [],
  };
}

function mergeRevisionOptions(
  commits: readonly EvolutionCommit[],
  searchResults: readonly EvolutionCommit[],
  tags: readonly EvolutionCommit[],
): EvolutionCommit[] {
  const bySha = new Map<string, EvolutionCommit>();
  for (const commit of [...commits, ...searchResults, ...tags]) {
    const current = bySha.get(commit.sha);
    if (!current) bySha.set(commit.sha, commit);
    else if (commit.tag) bySha.set(commit.sha, { ...current, tag: commit.tag });
  }
  return [...bySha.values()].sort((a, b) => b.committedAt.localeCompare(a.committedAt));
}

function relativeTime(value: string, referenceTime: string): string {
  const elapsed = Math.max(0, new Date(referenceTime).getTime() - new Date(value).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
}

function groupLabel(commit: EvolutionCommit, referenceTime: string): { key: string; label: string } {
  const date = new Date(commit.committedAt);
  const reference = new Date(referenceTime);
  const localDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayOffset = Math.round((localDay(reference) - localDay(date)) / 86_400_000);
  const dateLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date).toUpperCase();
  const label = dayOffset === 0 ? `TODAY · ${dateLabel}` : dayOffset === 1 ? `YESTERDAY · ${dateLabel}` : dateLabel;
  return { key: `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`, label };
}

function moduleDot(layer: EvolutionLayer): string {
  switch (layer) {
    case "UI": return "bg-evo-layer-ui";
    case "API": return "bg-evo-layer-api";
    case "Service": return "bg-evo-layer-service";
    case "Data": return "bg-evo-layer-data";
  }
}

function groupCommits(commits: readonly EvolutionCommit[], referenceTime: string) {
  const grouped = new Map<string, { label: string; commits: EvolutionCommit[] }>();
  for (const commit of commits) {
    const group = groupLabel(commit, referenceTime);
    const current = grouped.get(group.key) ?? { label: group.label, commits: [] };
    current.commits.push(commit);
    grouped.set(group.key, current);
  }
  return [...grouped.values()];
}

async function responseData<T>(response: Response): Promise<T> {
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && data.error && typeof data.error === "object" && "message" in data.error && typeof data.error.message === "string"
      ? data.error.message
      : "The request could not be completed.";
    throw new Error(message);
  }
  return data as T;
}

function SelectedDiffLine({ line }: { line: EvolutionDiffLine }) {
  if (line.kind === "hunk") {
    return <div className="evo-diff-hunk grid grid-cols-[44px_minmax(0,1fr)] px-2 py-0.5"><span aria-hidden="true" /><code className="whitespace-pre">{line.text}</code></div>;
  }
  const number = line.kind === "deleted" ? line.oldLine : line.newLine ?? line.oldLine;
  const lineClass = line.kind === "added" ? "evo-diff-added" : line.kind === "deleted" ? "evo-diff-deleted" : "";
  const numberClass = line.kind === "added" ? "text-evo-diff-add-number" : line.kind === "deleted" ? "text-evo-diff-del-number" : "text-evo-secondary";
  const sign = line.kind === "added" ? "+" : line.kind === "deleted" ? "−" : "";
  return <div className={`grid grid-cols-[44px_minmax(0,1fr)] px-2 py-0.5 ${lineClass}`}><span className={`select-none pr-4 text-right font-medium tabular-nums ${numberClass}`}>{number ?? ""}</span><code className="whitespace-pre"><span aria-hidden="true">{sign}</span>{line.text}</code></div>;
}

function ChangeBadge({ status }: { status: EvolutionCommit["files"][number]["status"] }) {
  const label = status === "ADDED" ? "A" : status === "DELETED" ? "D" : "M";
  const color = status === "ADDED"
    ? "border-evo-success-border bg-evo-success-soft text-evo-success"
    : status === "DELETED"
      ? "border-evo-danger-border bg-evo-danger-soft text-evo-danger"
      : "border-evo-amber-border bg-evo-amber-soft text-evo-amber";
  return <span className={`inline-flex rounded-md border px-1.5 py-0.5 font-rt-mono text-xs leading-4 ${color}`}>{label}</span>;
}

function StatusBadge({ status }: { status: EvolutionCommit["impacts"][number]["status"] }) {
  const appearance = status === "EVIDENCE_CHANGED"
    ? "border-evo-amber-border bg-evo-amber-soft text-evo-amber"
    : status === "MAY_BE_AFFECTED"
      ? "border-evo-amber-strong bg-white text-evo-amber"
      : "border-evo-outline bg-evo-neutral-soft text-evo-neutral-strong";
  const label = status === "EVIDENCE_CHANGED" ? "Evidence changed" : status === "MAY_BE_AFFECTED" ? "May be affected" : "Cited code unchanged";
  return <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs leading-4 ${appearance}`}>{label}</span>;
}

function ModuleChip({ module }: { module: EvolutionModule }) {
  return <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-evo-outline bg-evo-surface px-2 py-0.5 font-rt-mono text-xs leading-4 text-evo-text transition-colors duration-120 hover:bg-evo-neutral-soft">
    <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${moduleDot(module.layer)}`} />
    <span className="truncate">{module.name}</span>
  </span>;
}

function PreviewDialog({
  mode,
  commits,
  query,
  onQuery,
  onChoose,
  onCompare,
  onClose,
}: {
  mode: "jump" | "compare";
  commits: readonly EvolutionCommit[];
  query: string;
  onQuery: (query: string) => void;
  onChoose: (commit: EvolutionCommit) => void;
  onCompare: (base: EvolutionCommit, head: EvolutionCommit) => void;
  onClose: () => void;
}) {
  const matching = commits.filter((commit) => !query || `${commit.sha} ${commit.message} ${commit.authorName}`.toLowerCase().includes(query.toLowerCase()));
  const [baseSha, setBaseSha] = useState(commits[1]?.sha ?? commits[0]?.sha ?? "");
  const [headSha, setHeadSha] = useState(commits[0]?.sha ?? "");
  const [activeIndex, setActiveIndex] = useState(0);
  const resolvedBaseSha = matching.some((commit) => commit.sha === baseSha) ? baseSha : (matching[1]?.sha ?? matching[0]?.sha ?? "");
  const resolvedHeadSha = matching.some((commit) => commit.sha === headSha) ? headSha : (matching[0]?.sha ?? "");
  return <div className="evo-dialog-backdrop fixed inset-0 z-[100] flex items-start justify-center bg-evo-overlay/40 px-4 pt-16 sm:pt-16" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-labelledby="evolution-dialog-title" className="w-full max-w-xl overflow-hidden rounded-2xl border border-evo-outline-strong bg-evo-surface shadow-evo-dialog">
      <h2 id="evolution-dialog-title" className="sr-only">{mode === "jump" ? "Jump to a commit" : "Compare revisions"}</h2>
      {mode === "jump" ? <>
        <div className="flex items-center gap-2 border-b border-evo-outline px-4 py-3"><Search aria-hidden="true" className="h-4 w-4 text-evo-secondary" /><input autoFocus value={query} onChange={(event) => { onQuery(event.target.value); setActiveIndex(0); }} onKeyDown={(event) => { if (event.key === "Escape") onClose(); if (event.key === "ArrowDown" && matching.length) { event.preventDefault(); setActiveIndex((n) => (n + 1) % matching.length); } if (event.key === "ArrowUp" && matching.length) { event.preventDefault(); setActiveIndex((n) => (n - 1 + matching.length) % matching.length); } if (event.key === "Enter" && matching[activeIndex]) { event.preventDefault(); onChoose(matching[activeIndex]!); } }} placeholder="Search commits, authors, and hashes" className="min-w-0 flex-1 bg-transparent text-sm text-evo-text outline-none placeholder:text-evo-secondary" /><button type="button" onClick={onClose} className="rounded-md bg-evo-neutral-soft px-1.5 py-1 font-rt-mono text-xs text-evo-secondary">ESC</button></div>
        <div className="max-h-[55vh] overflow-y-auto p-2">{matching.length ? <ul className="space-y-1">{matching.map((commit, index) => <li key={commit.sha}><button type="button" onMouseEnter={() => setActiveIndex(index)} onClick={() => onChoose(commit)} className={`flex w-full items-start justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors duration-120 ${index === activeIndex ? "bg-evo-accent-soft" : "hover:bg-evo-neutral-soft"}`}><span className="min-w-0"><span className="block truncate text-sm font-medium text-evo-text">{commit.message}</span><span className="mt-1 block truncate font-rt-mono text-xs text-evo-secondary">{commit.authorName} · {commit.branch}</span></span><span className="shrink-0 font-rt-mono text-xs text-evo-accent">{shortSha(commit.sha)}</span></button></li>)}</ul> : <p className="px-4 py-10 text-center text-sm text-evo-secondary">No matching commits.</p>}</div>
        <div className="flex items-center justify-between border-t border-evo-outline px-4 py-2 text-xs text-evo-secondary"><span>↑ ↓ navigate · Enter select</span><span className="inline-flex items-center gap-1"><Command aria-hidden="true" className="h-3 w-3" />K</span></div>
      </> : <>
        <div className="flex items-center justify-between border-b border-evo-outline px-4 py-3"><div><p className="text-base font-semibold text-evo-text">Compare revisions</p><p className="mt-0.5 text-xs text-evo-secondary">Choose a base and head commit or release tag.</p></div><button type="button" aria-label="Close comparison picker" onClick={onClose} className="rounded-md p-1.5 text-evo-secondary hover:bg-evo-neutral-soft"><X aria-hidden="true" className="h-4 w-4" /></button></div>
        <div className="space-y-4 p-4"><label className="flex items-center gap-2 rounded-xl border border-evo-outline px-3 py-2 text-evo-secondary"><Search aria-hidden="true" className="h-4 w-4 shrink-0" /><span className="sr-only">Search commits and tags</span><input autoFocus value={query} onChange={(event) => { onQuery(event.target.value); setActiveIndex(0); }} placeholder="Search commits, authors, hashes, and tags" className="min-w-0 flex-1 bg-transparent text-sm text-evo-text outline-none placeholder:text-evo-secondary" /></label><label className="block space-y-1.5"><span className="text-xs font-semibold uppercase tracking-[0.1em] text-evo-secondary">Base revision</span><select value={resolvedBaseSha} onChange={(event) => setBaseSha(event.target.value)} className="w-full rounded-xl border border-evo-outline bg-evo-surface px-3 py-2 font-rt-mono text-xs text-evo-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent">{matching.map((commit) => <option key={`${commit.sha}-${commit.tag ?? "commit"}`} value={commit.sha}>{commit.tag ? `${commit.tag} · ` : ""}{shortSha(commit.sha)} · {commit.message}</option>)}</select></label><label className="block space-y-1.5"><span className="text-xs font-semibold uppercase tracking-[0.1em] text-evo-secondary">Compare with</span><select value={resolvedHeadSha} onChange={(event) => setHeadSha(event.target.value)} className="w-full rounded-xl border border-evo-outline bg-evo-surface px-3 py-2 font-rt-mono text-xs text-evo-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent">{matching.map((commit) => <option key={`${commit.sha}-${commit.tag ?? "commit"}`} value={commit.sha}>{commit.tag ? `${commit.tag} · ` : ""}{shortSha(commit.sha)} · {commit.message}</option>)}</select></label><div className="flex justify-end gap-2 border-t border-evo-outline pt-3"><button type="button" onClick={onClose} className="rounded-xl border border-evo-outline bg-white px-3 py-1.5 text-xs font-medium text-evo-text hover:bg-evo-neutral-soft">Cancel</button><button type="button" disabled={matching.length < 2 || resolvedBaseSha === resolvedHeadSha} onClick={() => { const base = commits.find((commit) => commit.sha === resolvedBaseSha) ?? matching.find((commit) => commit.sha === resolvedBaseSha); const head = commits.find((commit) => commit.sha === resolvedHeadSha) ?? matching.find((commit) => commit.sha === resolvedHeadSha); if (base && head && base.sha !== head.sha) onCompare(base, head); }} className="inline-flex items-center gap-1.5 rounded-xl bg-evo-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-evo-accent-hover disabled:opacity-50">Open comparison <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" /></button></div></div>
      </>}
    </section>
  </div>;
}

export function EvolutionStitchView({
  data,
  user,
  fontClassName,
  workspaces = [],
  workspace = null,
  repositories = [],
  selectedRepositoryId = null,
  aiAvailable = false,
  aiEnabled = true,
  repositoryExcluded = false,
  initialRange,
  initialModule,
  initialCommit,
  initialCompareOpen = false,
  interactive = false,
  loadError = null,
}: {
  data: EvolutionPageData;
  user: DashboardUser;
  fontClassName?: string;
  workspaces?: readonly DashboardWorkspaceLink[];
  workspace?: DashboardWorkspaceLink | null;
  repositories?: readonly EvolutionSidebarRepository[];
  selectedRepositoryId?: string | null;
  aiAvailable?: boolean;
  aiEnabled?: boolean;
  repositoryExcluded?: boolean;
  initialRange?: string;
  initialModule?: string;
  initialCommit?: string;
  initialCompareOpen?: boolean;
  interactive?: boolean;
  loadError?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pageData, setPageData] = useState(data);
  const ranges = useMemo(() => rangesForTags(pageData.availableTags), [pageData.availableTags]);
  const [collapsed, setCollapsed] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [selectedSha, setSelectedSha] = useState(initialCommit ?? data.selectedSha);
  const [focusedSha, setFocusedSha] = useState(initialCommit ?? data.selectedSha);
  const [range, setRange] = useState<TimeRange>(validRange(initialRange, ranges));
  const [moduleFilter, setModuleFilter] = useState(initialModule ?? "all");
  const [inspectorOpen, setInspectorOpen] = useState(Boolean(initialCommit ?? data.selectedSha));
  const [jumpOpen, setJumpOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(initialCompareOpen);
  const [query, setQuery] = useState("");
  const [selectedDiffPath, setSelectedDiffPath] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [jumpResults, setJumpResults] = useState<EvolutionCommit[] | null>(null);
  const [revisionTags, setRevisionTags] = useState<EvolutionCommit[]>([]);
  const [investigating, setInvestigating] = useState(false);
  const loadedDetails = useRef(new Set<string>());
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());
  const activeWorkspace: DashboardWorkspaceLink = workspace ?? { id: "fixture-workspace", name: "Acme Engineering", slug: pageData.repository.workspaceSlug, role: "OWNER" };
  const repository = { id: pageData.repository.id, fullName: pageData.repository.fullName };
  const selectedCommit = pageData.commits.find((commit) => commit.sha === selectedSha) ?? null;
  const mainButton = "inline-flex min-h-8 items-center justify-center gap-1 rounded-xl border border-evo-outline bg-white px-2 py-1 text-xs font-medium text-evo-text transition-colors duration-120 hover:bg-evo-neutral-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent";
  const eyebrow = "text-xs font-semibold uppercase tracking-[0.1em] text-evo-secondary";
  const mono = "font-rt-mono text-xs leading-4 tabular-nums text-evo-secondary";

  const rangeCommits = pageData.commits;
  const moduleOptions = pageData.moduleOptions;
  const visibleCommits = moduleFilter === "all"
    ? rangeCommits
    : rangeCommits.filter((commit) => commit.modules.some((item) => item.name === moduleFilter));
  const groupedCommits = useMemo(() => groupCommits(visibleCommits, pageData.referenceTime), [visibleCommits, pageData.referenceTime]);
  const changedFiles = selectedCommit?.files ?? [];
  const addedCount = changedFiles.filter((file) => file.status === "ADDED").length;
  const modifiedCount = changedFiles.filter((file) => file.status === "MODIFIED").length;
  const deletedCount = changedFiles.filter((file) => file.status === "DELETED").length;
  const activeDiff = selectedCommit?.diff && (!selectedDiffPath || selectedCommit.diff.path === selectedDiffPath) ? selectedCommit.diff : null;

  const evolutionApi = `/api/workspaces/${encodeURIComponent(pageData.repository.workspaceId)}/repositories/${encodeURIComponent(pageData.repository.id)}/evolution`;

  function updateUrl(changes: Record<string, string | null>) {
    if (!interactive || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    params.set("workspace", pageData.repository.workspaceId);
    params.set("repo", pageData.repository.id);
    params.set("branch", pageData.repository.branch);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === "" || value === "all") params.delete(key);
      else params.set(key, value);
    }
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  async function fetchPage(options: { range?: TimeRange; module?: string; cursor?: string | null; commit?: string | null; limit?: number } = {}) {
    const params = new URLSearchParams({ range: options.range ?? range, branch: pageData.repository.branch, limit: String(options.limit ?? 20) });
    const moduleName = options.module ?? moduleFilter;
    if (moduleName !== "all") params.set("module", moduleName);
    if (options.cursor) params.set("cursor", options.cursor);
    if (options.commit) params.set("commit", options.commit);
    return responseData<EvolutionPageData & { nextCursor: string | null }>(await fetch(`${evolutionApi}?${params}`, { cache: "no-store" }));
  }

  async function loadCommit(sha: string) {
    if (!interactive || !pageData.repository.id || loadedDetails.current.has(sha)) return;
    loadedDetails.current.add(sha);
    try {
      const commit = await responseData<EvolutionCommit>(await fetch(`${evolutionApi}/commits/${encodeURIComponent(sha)}`, { cache: "no-store" }));
      let resolvedCommit = commit;
      if (aiEnabled && aiAvailable && !repositoryExcluded) {
        try {
          const summary = await responseData<{ sha: string; summary: string; summaryKind: EvolutionCommit["summaryKind"] }>(await fetch(`${evolutionApi}/commits/${encodeURIComponent(sha)}/summary`, { method: "POST" }));
          resolvedCommit = { ...commit, summary: summary.summary, summaryKind: summary.summaryKind };
        } catch {
          // The deterministic summary from the commit detail remains visible if AI is rate limited or unavailable.
        }
      }
      setPageData((current) => ({
        ...current,
        commits: current.commits.some((item) => item.sha === resolvedCommit.sha)
          ? current.commits.map((item) => item.sha === resolvedCommit.sha ? resolvedCommit : item)
          : [resolvedCommit, ...current.commits],
        selectedSha: resolvedCommit.sha,
      }));
    } catch (error) {
      loadedDetails.current.delete(sha);
      setToast(error instanceof Error ? error.message : "Unable to load commit details.");
    }
  }

  useEffect(() => {
    if (!interactive || !initialCommit) return;
    const frame = window.requestAnimationFrame(() => void loadCommit(initialCommit));
    return () => window.cancelAnimationFrame(frame);
    // The initial selection is intentionally loaded once for this workspace/repository keyed view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive, initialCommit]);

  async function setCommit(commit: EvolutionCommit, shouldOpenInspector = true) {
    setSelectedSha(commit.sha);
    setSelectedDiffPath(null);
    setInspectorOpen(shouldOpenInspector);
    updateUrl({ commit: commit.sha });
    if (shouldOpenInspector) void loadCommit(commit.sha);
  }

  async function changeRange(nextRange: TimeRange) {
    setRange(nextRange);
    setLoading(true);
    updateUrl({ range: nextRange });
    try {
      const next = await fetchPage({ range: nextRange, module: moduleFilter });
      setPageData(next);
      setSelectedSha(next.selectedSha);
      if (next.selectedSha) void loadCommit(next.selectedSha);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to update the time range.");
    } finally {
      setLoading(false);
    }
  }

  async function changeModule(nextModule: string) {
    setModuleFilter(nextModule);
    setLoading(true);
    updateUrl({ module: nextModule });
    try {
      const next = await fetchPage({ range, module: nextModule });
      setPageData(next);
      setSelectedSha(next.selectedSha);
      if (next.selectedSha) void loadCommit(next.selectedSha);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to filter commits.");
    } finally {
      setLoading(false);
    }
  }

  async function syncHistory() {
    if (!interactive || syncing) return;
    setSyncing(true);
    try {
      await responseData(await fetch(`${evolutionApi}/sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ branch: pageData.repository.branch }),
      }));
      const refreshed = await fetchPage({ range, module: moduleFilter });
      setPageData(refreshed);
      setSelectedSha(refreshed.selectedSha);
      if (refreshed.selectedSha) void loadCommit(refreshed.selectedSha);
      setToast(refreshed.commits.length ? "Repository history synced" : "No commits found in the last 90 days");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to sync repository history.");
    } finally {
      setSyncing(false);
    }
  }

  async function loadOlder() {
    if (!interactive || loading) return;
    setLoading(true);
    try {
      if (pageData.nextCursor) {
        const next = await fetchPage({ cursor: pageData.nextCursor });
        setPageData((current) => ({ ...next, selectedSha: current.selectedSha, commits: [...current.commits, ...next.commits.filter((row) => !current.commits.some((present) => present.sha === row.sha))] }));
        const firstNew = next.commits[0];
        if (firstNew) requestAnimationFrame(() => buttonRefs.current.get(firstNew.sha)?.focus());
      } else if (pageData.hasNextPage) {
        await responseData(await fetch(`${evolutionApi}/sync`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ branch: pageData.repository.branch }) }));
        const firstPage = await fetchPage();
        if (firstPage.nextCursor) {
          const next = await fetchPage({ cursor: firstPage.nextCursor });
          setPageData((current) => ({ ...next, selectedSha: current.selectedSha, commits: [...current.commits, ...next.commits.filter((row) => !current.commits.some((present) => present.sha === row.sha))] }));
          const firstNew = next.commits[0];
          if (firstNew) requestAnimationFrame(() => buttonRefs.current.get(firstNew.sha)?.focus());
        } else {
          setPageData((current) => ({ ...firstPage, selectedSha: current.selectedSha, commits: [...current.commits, ...firstPage.commits.filter((row) => !current.commits.some((present) => present.sha === row.sha))] }));
        }
      }
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to load older commits.");
    } finally {
      setLoading(false);
    }
  }

  function compareRevisions(base: EvolutionCommit, head: EvolutionCommit) {
    const params = new URLSearchParams({ workspace: pageData.repository.workspaceId, repo: pageData.repository.id, base: base.sha, head: head.sha });
    setCompareOpen(false);
    if (interactive) router.push(`/dashboard/architecture?${params.toString()}`);
    else setToast("Architecture comparison is available in the signed-in workspace.");
  }

  function openComparePicker() {
    setJumpResults(null);
    setRevisionTags([]);
    setQuery("");
    setCompareOpen(true);
  }

  function closeComparePicker() {
    setCompareOpen(false);
    setQuery("");
    updateUrl({ compare: null });
  }

  async function investigateSelectedCommit() {
    if (!selectedCommit || !interactive || investigating) return;
    if (!aiEnabled) { setToast("AI Investigations are turned off for this workspace. Saved reports stay readable; new investigations and follow-ups are paused."); return; }
    if (repositoryExcluded) { setToast("This repository is excluded from AI Investigations."); return; }
    if (!aiAvailable) { setToast("AI provider is not configured."); return; }
    if (selectedCommit.sha !== pageData.repository.indexedSha) { setToast("Index this commit before starting an investigation."); return; }
    setInvestigating(true);
    try {
      const scope = selectedCommit.files[0]?.path ?? selectedCommit.modules[0]?.name ?? selectedCommit.message;
      const result = await responseData<{ investigation: { id: string } }>(await fetch("/api/investigations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repo: pageData.repository.id,
          question: `Explain the changes introduced by ${selectedCommit.sha.slice(0, 7)}: ${selectedCommit.message}`.slice(0, 1000),
          scope,
          ref: selectedCommit.branch,
          idempotencyKey: `evolution-${pageData.repository.id}-${selectedCommit.sha}`,
        }),
      }));
      router.push(`/dashboard/investigations/${encodeURIComponent(result.investigation.id)}`);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to start the investigation.");
    } finally {
      setInvestigating(false);
    }
  }

  function openCommitDiff() {
    if (!selectedCommit) return;
    if (interactive) window.open(`${pageData.repository.url}/commit/${encodeURIComponent(selectedCommit.sha)}`, "_blank", "noopener,noreferrer");
    else setToast("Full commit diffs open on GitHub in the signed-in workspace.");
  }

  function openArchitectureImpact(moduleName?: string) {
    if (!selectedCommit || !interactive) { setToast("Architecture impact is available in the signed-in workspace."); return; }
    const params = new URLSearchParams({ workspace: pageData.repository.workspaceId, repo: pageData.repository.id });
    if (selectedCommit.parentShas?.[0]) {
      params.set("base", selectedCommit.parentShas[0]);
      params.set("head", selectedCommit.sha);
    } else if (moduleName) {
      params.set("selected", moduleName);
    }
    router.push(`/dashboard/architecture?${params.toString()}`);
  }

  function openInvestigation(impactId: string) {
    if (!interactive || impactId.startsWith("fixture-")) { setToast("This saved investigation is available in the signed-in workspace."); return; }
    router.push(`/dashboard/investigations/${encodeURIComponent(impactId)}`);
  }

  async function selectDiffPath(path: string) {
    setSelectedDiffPath(path);
    if (!interactive || !selectedCommit) return;
    try {
      const response = await responseData<{ sha: string; diff: EvolutionCommit["diff"] }>(await fetch(`${evolutionApi}/commits/${encodeURIComponent(selectedCommit.sha)}/diff?path=${encodeURIComponent(path)}`, { cache: "no-store" }));
      setPageData((current) => ({ ...current, commits: current.commits.map((commit) => commit.sha === response.sha ? { ...commit, diff: response.diff } : commit) }));
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to load the selected file diff.");
    }
  }

  function codeSearchHref(queryText: string, scope: "symbols" | "files") {
    const params = new URLSearchParams({ workspace: pageData.repository.workspaceId, repo: pageData.repository.fullName, scope: scope === "symbols" ? "symbols" : "files", q: queryText });
    if (selectedCommit && selectedCommit.sha === pageData.repository.indexedSha) params.set("branch", selectedCommit.branch);
    return `/dashboard/search?${params.toString()}`;
  }

  const keyboardActions = useRef<EvolutionKeyboardActions>({
    setCommit: async () => undefined,
    changeModule: async () => undefined,
    changeRange: async () => undefined,
    closeCompare: () => {},
  });
  useEffect(() => {
    keyboardActions.current = { setCommit, changeModule, changeRange, closeCompare: closeComparePicker };
  });

  useEffect(() => {
    if (!interactive || (!jumpOpen && !compareOpen) || query.trim().length < 2) return;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      const params = new URLSearchParams({ q: query.trim(), branch: pageData.repository.branch, limit: "10" });
      void fetch(`${evolutionApi}/search?${params}`, { cache: "no-store" })
        .then((response) => responseData<{
          commits: Array<{ sha: string; message: string; authorName: string | null; committedAt: string }>;
          tags: Array<{ name: string; targetSha: string; targetCommittedAt: string | null }>;
        }>(response))
        .then((result) => {
          setJumpResults(result.commits.map((row) => pageData.commits.find((item) => item.sha === row.sha) ?? commitSearchOption(row, pageData.repository.branch)));
          setRevisionTags(result.tags.map((tag) => {
            const existing = pageData.commits.find((item) => item.sha === tag.targetSha);
            const row = { sha: tag.targetSha, message: `Tag ${tag.name}`, authorName: "Release tag", committedAt: tag.targetCommittedAt ?? pageData.referenceTime };
            return existing ? { ...existing, tag: tag.name } : commitSearchOption(row, pageData.repository.branch, tag.name);
          }));
        })
        .catch(() => { setJumpResults([]); setRevisionTags([]); });
    }, 180);
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); };
  }, [compareOpen, evolutionApi, interactive, jumpOpen, pageData.commits, pageData.referenceTime, pageData.repository.branch, query]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target;
      const isTyping = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setJumpOpen(true);
      } else if (!isTyping && event.key === "/") {
        event.preventDefault();
        setJumpOpen(true);
      } else if (event.key === "Escape") {
        if (jumpOpen || compareOpen) {
          setJumpOpen(false);
          if (compareOpen) keyboardActions.current.closeCompare();
          else { setQuery(""); setJumpResults(null); }
        }
        else if (moduleFilter !== "all") void keyboardActions.current.changeModule("all");
        else setInspectorOpen(false);
      } else if (!isTyping && (event.key === "[" || event.key === "]")) {
        event.preventDefault();
        const index = ranges.findIndex((item) => item.id === range);
        const next = ranges[(index + (event.key === "]" ? 1 : ranges.length - 1)) % ranges.length];
        if (next) void keyboardActions.current.changeRange(next.id);
      } else if (!isTyping && (event.key === "j" || event.key === "k" || event.key === "ArrowDown" || event.key === "ArrowUp")) {
        const index = visibleCommits.findIndex((commit) => commit.sha === focusedSha);
        const direction = event.key === "j" || event.key === "ArrowDown" ? 1 : -1;
        const next = visibleCommits[Math.min(visibleCommits.length - 1, Math.max(0, index < 0 ? 0 : index + direction))];
        if (next) {
          event.preventDefault();
          setFocusedSha(next.sha);
          requestAnimationFrame(() => buttonRefs.current.get(next.sha)?.focus());
        }
      } else if (!isTyping && event.key === "Enter") {
        const focused = visibleCommits.find((commit) => commit.sha === focusedSha);
        if (focused) { event.preventDefault(); void keyboardActions.current.setCommit(focused); }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compareOpen, focusedSha, jumpOpen, moduleFilter, range, ranges, visibleCommits]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const notifications: readonly DashboardNotification[] = [];
  const searchAction = () => { setJumpResults(null); setRevisionTags([]); setJumpOpen(true); setQuery(""); };
  const harmlessPreviewAction = (label: string) => setToast(`${label} is available in the signed-in workspace.`);

  return <div className={`evolution-page dashboard-page flex h-dvh overflow-hidden bg-evo-canvas text-evo-text ${fontClassName ?? ""}`}>
    <DashboardSidebar
      user={user}
      repositories={repositories.length ? repositories : (repository.id ? [repository] : [])}
      selectedRepository={repositories.find((item) => item.id === selectedRepositoryId) ?? (repository.id ? repository : null)}
      workspaces={workspaces.length ? workspaces : [activeWorkspace]}
      workspaceId={activeWorkspace.id}
      workspaceName={activeWorkspace.slug}
      activeItem="evolution"
      evolutionHref={`/dashboard/evolution?workspace=${encodeURIComponent(activeWorkspace.id)}${repository.id ? `&repo=${encodeURIComponent(repository.id)}` : ""}`}
      architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(activeWorkspace.id)}${repository.id ? `&repo=${encodeURIComponent(repository.id)}` : ""}`}
      investigationsHref={`/dashboard/investigations?workspace=${encodeURIComponent(activeWorkspace.id)}${repository.id ? `&repo=${encodeURIComponent(repository.fullName)}` : ""}`}
      collapsed={collapsed}
      mobileOpen={mobileOpen}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
      onCloseMobile={() => setMobileOpen(false)}
      onSelectRepository={(nextRepository) => {
        if (interactive) router.push(`/dashboard/evolution?workspace=${encodeURIComponent(activeWorkspace.id)}&repo=${encodeURIComponent(nextRepository.id)}`);
        else harmlessPreviewAction("Repository selection");
      }}
      isDemoWorkspace={false}
      evolutionLayout
    />
    <div className={`flex h-dvh min-w-0 flex-1 flex-col transition-[padding] duration-200 ${collapsed ? "lg:pl-16" : "lg:pl-[240px]"}`}>
      <DashboardHeader
        user={user}
        onOpenSearch={searchAction}
        workspaceName={pageData.repository.workspaceSlug}
        subBreadcrumb={pageData.repository.fullName}
        pageTitle="Evolution"
        notifications={notifications}
        compactSearch
        compact
        showAccountControls={false}
        searchLabel="Jump to a commit"
        mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-evo-secondary transition-colors hover:bg-evo-neutral-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent lg:hidden"><Menu aria-hidden="true" className="h-4 w-4" /></button>}
        rightUtilityExtra={<>
          <span className="hidden max-w-[360px] items-center gap-1 truncate rounded-xl border border-evo-outline bg-evo-neutral-soft px-2 py-1 font-rt-mono text-xs text-evo-secondary xl:inline-flex">{pageData.repository.fullName} · {pageData.repository.branch} · {shortSha(pageData.repository.headSha)}</span>
          <button type="button" onClick={openComparePicker} disabled={pageData.totalCommits < 2} className={`${mainButton} hidden sm:inline-flex disabled:cursor-not-allowed disabled:opacity-50`}><GitCompareArrows aria-hidden="true" className="h-3.5 w-3.5 text-evo-accent" />Compare revisions</button>
        </>}
      />

      {loadError ? <div role="alert" className="border-b border-evo-danger-border bg-evo-danger-soft px-4 py-2 text-sm text-evo-danger lg:px-6">{loadError}</div> : null}

      <section aria-label="Repository evolution summary" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-evo-outline bg-evo-surface px-4 py-2 lg:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm text-evo-secondary" aria-live="polite">
          <Stat value={pageData.stats.commits} label="commits analyzed" />
          <span aria-hidden="true">·</span>
          <Stat value={pageData.stats.filesChanged} label="files changed" />
          <span aria-hidden="true" className="hidden sm:inline">·</span>
          <span className="hidden sm:inline-flex"><Stat value={pageData.stats.modulesAffected} label="modules affected" /></span>
          <span aria-hidden="true" className="hidden md:inline">·</span>
          <span className="hidden md:inline-flex"><Stat value={pageData.stats.dependencyChanges} label="dependency changes" /></span>
        </div>
        <div className="flex w-full shrink-0 gap-1 overflow-x-auto pb-0.5 sm:w-auto" role="group" aria-label="Change timeline date range">
          {ranges.map((item) => <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => void changeRange(item.id)} className={`shrink-0 rounded-xl border px-2 py-1 text-xs font-medium transition-colors duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent ${range === item.id ? "border-evo-indigo-border bg-evo-accent-soft text-evo-accent" : "border-evo-outline bg-white text-evo-secondary hover:bg-evo-neutral-soft"}`}>{item.label}</button>)}
        </div>
      </section>

      <main className="evo-workspace grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-auto p-4 lg:grid-cols-12 lg:overflow-hidden lg:p-6">
        <section aria-labelledby="change-timeline-title" className="evo-panel evo-timeline-panel flex min-h-[520px] flex-col overflow-hidden rounded-xl border border-evo-outline bg-evo-surface lg:col-span-6 lg:min-h-0">
          <div className="shrink-0 border-b border-evo-outline px-4 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2"><h1 id="change-timeline-title" className="font-title text-base font-semibold leading-6 tracking-[-0.1px] text-evo-text">Change timeline</h1><span className="hidden truncate font-rt-mono text-xs leading-4 tabular-nums text-evo-secondary sm:inline">{pageData.repository.branch} · HEAD {shortSha(pageData.repository.headSha)}</span></div>
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto" role="group" aria-label="Filter by module">
                <button type="button" aria-pressed={moduleFilter === "all"} onClick={() => { if (moduleFilter !== "all") void changeModule("all"); }} className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors duration-120 ${moduleFilter === "all" ? "border-evo-indigo-border bg-evo-accent-soft text-evo-accent" : "border-evo-outline bg-white text-evo-secondary hover:bg-evo-neutral-soft"}`}>All modules</button>
                {moduleOptions.map((module) => <button key={module.name} type="button" aria-pressed={moduleFilter === module.name} onClick={() => void changeModule(moduleFilter === module.name ? "all" : module.name)} className={`shrink-0 rounded-md border px-2 py-0.5 font-rt-mono text-xs leading-4 transition-colors duration-120 ${moduleFilter === module.name ? "border-evo-indigo-border bg-evo-accent-soft text-evo-accent" : "border-evo-outline bg-white text-evo-secondary hover:bg-evo-neutral-soft"}`}>{module.name}</button>)}
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto" aria-live="polite" aria-busy={loading || syncing}>
            {loading || syncing ? <div className="flex items-center gap-2 border-b border-evo-outline bg-evo-neutral-soft px-4 py-2 text-xs text-evo-secondary"><span className="h-3 w-3 animate-spin rounded-full border-2 border-evo-indigo-border border-t-evo-accent" />{syncing ? "Syncing repository history…" : "Updating commit history…"}</div> : null}
            {!pageData.repository.id ? <EmptyState title="Choose a repository" detail="Select a readable repository from the sidebar to view its commit history." /> : null}
            {pageData.syncState === "NOT_SYNCED" && pageData.repository.id ? <EmptyState title="No commit history synced yet" detail="Sync up to 90 days of commits to start exploring repository changes." action={<button type="button" disabled={syncing} onClick={() => void syncHistory()} className="rounded-xl bg-evo-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60">{syncing ? "Syncing…" : "Sync history"}</button>} /> : null}
            {pageData.syncState === "NOT_INDEXED" ? <EmptyState title="Repository not indexed" detail="Index this repository before exploring architectural changes." /> : null}
            {pageData.syncState === "ACCESS_REVOKED" ? <EmptyState title="GitHub access changed" detail="Reconnect GitHub or choose a repository you can read." /> : null}
            {pageData.syncState === "READY" && groupedCommits.length ? groupedCommits.map((group) => <section key={group.label} aria-labelledby={`evo-day-${group.label.replaceAll(" ", "-")}`}>
              <div className="flex items-center justify-between border-b border-evo-outline bg-evo-neutral-soft/60 px-4 py-1"><h2 id={`evo-day-${group.label.replaceAll(" ", "-")}`} className={eyebrow}>{group.label}</h2><span className={mono}>{group.commits.length} {group.commits.length === 1 ? "commit" : "commits"}</span></div>
              <div role="listbox" aria-label={`${group.label} commits`} className="divide-y divide-evo-outline">
                {group.commits.map((commit) => {
                  const active = commit.sha === selectedSha;
                  const branchTag = commit.tag ?? (commit.sha === pageData.repository.headSha ? commit.branch : null);
                  return <div role="option" aria-selected={active} key={commit.sha} className="relative">
                    <button ref={(node) => { if (node) buttonRefs.current.set(commit.sha, node); else buttonRefs.current.delete(commit.sha); }} type="button" tabIndex={focusedSha === commit.sha ? 0 : -1} onFocus={() => setFocusedSha(commit.sha)} onClick={() => void setCommit(commit)} title={commit.message} className={`evo-entry flex w-full flex-col gap-1 px-4 py-2 text-left transition-colors duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-evo-accent ${active ? "evo-entry-active" : "bg-evo-surface"}`}>
                      <span className="flex min-w-0 items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2"><span className="truncate font-title text-base font-semibold leading-6 tracking-[-0.1px] text-evo-text">{commit.message}</span>{branchTag ? <span className={`hidden shrink-0 rounded-md border px-1.5 py-0.5 font-rt-mono text-xs leading-4 sm:inline-flex ${commit.tag ? "border-evo-success-border bg-evo-success-soft text-evo-success" : "border-evo-indigo-border bg-evo-accent-soft text-evo-accent"}`}>{branchTag}</span> : null}</span>
                        <span className={`shrink-0 font-rt-mono text-xs leading-4 tabular-nums ${active ? "text-evo-accent" : "text-evo-secondary"}`}>{shortSha(commit.sha)}</span>
                      </span>
                      <span className="line-clamp-2 text-sm leading-[18px] text-evo-secondary">{commit.description}</span>
                      <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-1">{commit.modules.map((module) => <ModuleChip key={module.name} module={module} />)}</span>
                        <span className="font-rt-mono text-xs leading-4 tabular-nums text-evo-secondary">{commit.authorName} · {relativeTime(commit.committedAt, pageData.referenceTime)} · {commit.filesChangedCount} {commit.filesChangedCount === 1 ? "file" : "files"}</span>
                      </span>
                    </button>
                  </div>;
                })}
              </div>
            </section>) : null}
            {pageData.syncState === "READY" && !groupedCommits.length ? <EmptyState title="No commits in this range" detail={`No commits in the selected range. Try ${range === "14d" ? "30 days" : "a different range"}.`} /> : null}
          </div>

          <footer className="flex shrink-0 items-center justify-center gap-1 border-t border-evo-outline px-4 py-2 text-sm text-evo-secondary">
            <span>Showing {visibleCommits.length} of {pageData.totalCommits} commits</span>{pageData.hasNextPage ? <><span aria-hidden="true">·</span><button type="button" disabled={loading || syncing} onClick={() => void loadOlder()} className="text-sm font-medium text-evo-accent hover:underline disabled:opacity-60">{loading ? "Loading…" : "Load older"}</button></> : null}
          </footer>
        </section>

        {inspectorOpen && <button type="button" aria-label="Close change inspector" onClick={() => setInspectorOpen(false)} className="evo-mobile-backdrop fixed inset-0 z-30 bg-evo-overlay/30 lg:hidden" />}
        <section aria-labelledby="revision-inspector-title" aria-label="Change impact inspector" data-open={inspectorOpen} className="evo-panel evo-inspector-panel flex min-h-[520px] flex-col overflow-hidden rounded-xl border border-evo-outline bg-evo-surface lg:col-span-6 lg:min-h-0">
          {selectedCommit ? <>
            <header className="shrink-0 border-b border-evo-outline bg-evo-surface px-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1 font-rt-mono text-xs leading-4 text-evo-secondary">
                  <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(selectedCommit.sha); setToast("Commit hash copied"); } catch { setToast("Clipboard access is unavailable"); } }} title="Copy commit hash" className="rounded-md border border-evo-indigo-border bg-evo-accent-soft px-1.5 py-0.5 text-evo-accent hover:bg-evo-surface">{shortSha(selectedCommit.sha)}</button>
                  <span className="truncate">{selectedCommit.authorName}</span><span aria-hidden="true">·</span><span className="shrink-0">{relativeTime(selectedCommit.committedAt, pageData.referenceTime)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button type="button" onClick={openCommitDiff} className={`${mainButton} hidden sm:inline-flex`}><GitCommitHorizontal aria-hidden="true" className="h-3.5 w-3.5" />Open diff</button>
                  <button type="button" onClick={() => openArchitectureImpact()} className={`${mainButton} hidden sm:inline-flex`}><GitBranch aria-hidden="true" className="h-3.5 w-3.5 text-evo-accent" />View architecture impact</button>
                  <button type="button" disabled={investigating || !aiAvailable || !aiEnabled || repositoryExcluded || selectedCommit.sha !== pageData.repository.indexedSha} title={!aiEnabled ? "AI Investigations are turned off for this workspace" : repositoryExcluded ? "This repository is excluded from AI Investigations" : !aiAvailable ? "AI provider is not configured" : selectedCommit.sha !== pageData.repository.indexedSha ? "Index this commit before starting an investigation" : undefined} onClick={() => void investigateSelectedCommit()} className="inline-flex min-h-8 items-center justify-center gap-1 rounded-xl bg-evo-accent px-2 py-1 text-xs font-medium text-white transition-colors duration-120 hover:bg-evo-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent disabled:cursor-not-allowed disabled:opacity-55"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />{investigating ? "Starting…" : !aiEnabled || repositoryExcluded ? "AI unavailable" : "Investigate this change"}</button>
                </div>
              </div>
              {interactive && selectedCommit.sha !== pageData.repository.indexedSha ? <p role="note" className="mt-2 text-xs leading-4 text-evo-secondary">Investigations require the repository&apos;s indexed revision. This commit is historical and has not been indexed.</p> : null}
              <div className="mt-2 flex items-start justify-between gap-2"><h2 id="revision-inspector-title" className="min-w-0 font-headline text-xl font-semibold leading-7 tracking-[-0.25px] text-evo-text">{selectedCommit.message}</h2><button type="button" onClick={() => setInspectorOpen(false)} className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-evo-outline px-2 py-1 text-xs text-evo-secondary md:inline-flex lg:hidden"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Back</button></div>
            </header>

            <div key={selectedCommit.sha} className="evo-inspector-content min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              <section className="space-y-1">
                <div className="flex items-center gap-2"><h3 className={eyebrow}>AI SUMMARY</h3>{selectedCommit.summaryKind === "DETERMINISTIC" ? <span className="rounded-md border border-evo-outline bg-evo-neutral-soft px-1.5 py-0.5 text-[10px] leading-4 text-evo-secondary">Deterministic</span> : null}</div>
                <p className="text-sm leading-[18px] text-evo-text">{selectedCommit.summary ?? (selectedCommit.description || "Summary unavailable for this commit.")}</p>
              </section>

              <section className="space-y-1 border-t border-evo-outline pt-2">
                <h3 className={eyebrow}>INVESTIGATION IMPACT · {selectedCommit.impacts.length} SAVED INVESTIGATIONS</h3>
                {selectedCommit.impacts.length ? <div className="overflow-hidden rounded-xl border border-evo-outline divide-y divide-evo-outline">{selectedCommit.impacts.map((impact) => <Link key={impact.id} href={`/dashboard/investigations/${encodeURIComponent(impact.id)}`} onClick={(event) => { if (!interactive || impact.id.startsWith("fixture-")) { event.preventDefault(); openInvestigation(impact.id); } }} className="flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left transition-colors duration-120 hover:bg-evo-neutral-soft"><span className="min-w-0"><span className="block text-sm font-medium leading-5 text-evo-text">{impact.title}</span><span className="mt-0.5 block truncate font-rt-mono text-xs leading-4 text-evo-secondary">{impact.detail}</span></span><StatusBadge status={impact.status} /></Link>)}</div> : <p className="text-sm leading-[18px] text-evo-secondary">No saved investigations cite code changed in this commit.</p>}
                {selectedCommit.impacts.length ? <p className="text-sm leading-[18px] text-evo-secondary">Impact checks compare cited source ranges and module attribution; they do not trace historical callers. Unchanged cited ranges do not establish that surrounding behaviour is unchanged.</p> : null}
              </section>

              <section className="space-y-1 border-t border-evo-outline pt-2">
                <div className="flex items-center justify-between gap-2"><h3 className={eyebrow}>RELEVANT DIFF</h3><span title={activeDiff?.path ?? "No diff available"} className="max-w-[60%] truncate font-rt-mono text-xs text-evo-text">{selectedDiffPath ?? activeDiff?.path ?? "Diff unavailable"}</span></div>
                {activeDiff ? <div tabIndex={0} aria-label={`Source diff for ${activeDiff.path}`} className="overflow-x-auto rounded-xl border border-evo-outline bg-evo-diff py-1 font-rt-mono text-xs leading-[1.625] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-evo-accent">{activeDiff.lines.map((line, index) => <SelectedDiffLine key={`${line.kind}-${index}`} line={line} />)}</div> : <p className="rounded-lg border border-evo-outline bg-evo-diff px-3 py-3 text-sm text-evo-secondary">{selectedDiffPath ? "No diff is loaded for this file." : "Source diff is unavailable for this commit."}</p>}
              </section>

              <section className="space-y-1 border-t border-evo-outline pt-2">
                <div className="flex items-center justify-between gap-2"><h3 className={eyebrow}>FILES CHANGED</h3><span className={mono}>{addedCount} added · {modifiedCount} modified · {deletedCount} deleted</span></div>
                {interactive && selectedCommit.sha !== pageData.repository.indexedSha && (selectedCommit.files.length || selectedCommit.symbols.length) ? <p role="note" className="text-xs leading-4 text-evo-secondary">Code Search links are available only for the repository&apos;s indexed revision; this commit has not been indexed.</p> : null}
                {selectedCommit.files.length ? <div className="overflow-hidden rounded-xl border border-evo-outline divide-y divide-evo-outline">{selectedCommit.files.map((file) => <div key={file.path} className={`flex w-full min-w-0 items-center justify-between gap-2 px-2 py-1 transition-colors duration-120 hover:bg-evo-neutral-soft ${selectedDiffPath === file.path ? "bg-evo-surface-soft" : "bg-evo-surface"}`}><button type="button" onClick={() => void selectDiffPath(file.path)} title={file.path} className="flex min-w-0 flex-1 items-center gap-1.5 text-left"><ChangeBadge status={file.status} /><span className="truncate font-rt-mono text-xs text-evo-text">{file.path}</span></button><span className={`${mono} shrink-0`}>+{file.additions} −{file.deletions}</span>{interactive && selectedCommit.sha === pageData.repository.indexedSha ? <Link aria-label={`Open ${file.path} in Code Search`} title="Open in Code Search" href={codeSearchHref(file.path, "files")} className="rounded p-1 text-evo-secondary hover:bg-evo-neutral-soft hover:text-evo-accent"><Code2 aria-hidden="true" className="h-3.5 w-3.5" /></Link> : null}</div>)}</div> : <p className="text-sm text-evo-secondary">Changed-file details are unavailable.</p>}
                <div className="space-y-1 pt-1"><h4 className={eyebrow}>SYMBOLS</h4><div className="flex flex-wrap gap-1">{selectedCommit.symbols.length ? selectedCommit.symbols.map((symbol) => { const chip = <span className={`inline-flex rounded-md border px-2 py-0.5 font-rt-mono text-xs transition-colors hover:bg-evo-neutral-soft ${symbol.change === "ADDED" ? "border-evo-success-border bg-evo-success-soft text-evo-success" : symbol.change === "DELETED" ? "border-evo-danger-border bg-evo-danger-soft text-evo-danger" : "border-evo-outline bg-evo-surface text-evo-accent"}`}>{symbol.change === "ADDED" ? "+" : symbol.change === "DELETED" ? "−" : "~"} {symbol.name}</span>; return interactive && selectedCommit.sha === pageData.repository.indexedSha ? <Link key={`${symbol.path}:${symbol.name}`} title={`${symbol.path} · ${symbol.name}`} href={codeSearchHref(symbol.name, "symbols")}>{chip}</Link> : <span key={`${symbol.path}:${symbol.name}`} title={`${symbol.path} · ${symbol.name}`}>{chip}</span>; }) : <span className="text-sm text-evo-secondary">{selectedCommit.symbolStatus === "CHECKED" ? "No symbol changes detected." : "Symbol data unavailable."}</span>}</div></div>
              </section>

              <section className="grid gap-4 border-t border-evo-outline pt-2 sm:grid-cols-2">
                <div className="space-y-1"><h3 className={eyebrow}>AFFECTED MODULES</h3><div className="flex flex-wrap gap-1">{selectedCommit.modules.length ? selectedCommit.modules.map((module) => <button key={module.name} type="button" onClick={() => openArchitectureImpact(module.name)}><ModuleChip module={module} /></button>) : <span className="text-sm text-evo-secondary">No module changes.</span>}</div></div>
                <div className="space-y-1"><h3 className={eyebrow}>DEPENDENCIES</h3>{selectedCommit.dependencyStatus === "UNAVAILABLE" ? <p className="font-rt-mono text-xs text-evo-secondary">Dependency data unavailable</p> : selectedCommit.dependencies.length ? <ul className="space-y-1">{selectedCommit.dependencies.map((dependency) => <li key={dependency.packageName} className="font-rt-mono text-xs leading-4 text-evo-secondary">{dependency.change} {dependency.packageName}{dependency.beforeVersion ? ` ${dependency.beforeVersion} → ${dependency.afterVersion ?? "removed"}` : dependency.afterVersion ? ` ${dependency.afterVersion}` : ""}</li>)}</ul> : <p className="font-rt-mono text-xs text-evo-secondary">No dependency changes</p>}</div>
              </section>
            </div>
          </> : <EmptyState title="Select a commit" detail="Choose a commit in the timeline to inspect its changes and impact." />}
        </section>
      </main>
    </div>

    {jumpOpen ? <PreviewDialog mode="jump" commits={jumpResults ?? pageData.commits} query={query} onQuery={setQuery} onChoose={(commit) => { void setCommit(commit); setJumpOpen(false); setQuery(""); setJumpResults(null); }} onCompare={() => undefined} onClose={() => { setJumpOpen(false); setQuery(""); setJumpResults(null); }} /> : null}
    {compareOpen ? <PreviewDialog mode="compare" commits={mergeRevisionOptions(pageData.commits, jumpResults ?? [], revisionTags)} query={query} onQuery={setQuery} onChoose={(commit) => { void setCommit(commit); setCompareOpen(false); }} onCompare={compareRevisions} onClose={closeComparePicker} /> : null}
    {toast ? <div role="status" aria-live="polite" className="fixed bottom-4 left-1/2 z-[110] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-evo-outline bg-evo-surface px-3 py-2 text-sm text-evo-text shadow-lg"><Check aria-hidden="true" className="h-4 w-4 text-evo-success" />{toast}</div> : null}
  </div>;
}

function Stat({ value, label }: { value: number; label: string }) {
  return <span className="inline-flex items-baseline gap-1 whitespace-nowrap"><span className="font-rt-mono text-xs font-medium tabular-nums text-evo-text">{value}</span><span>{label}</span></span>;
}

function EmptyState({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return <div className="flex min-h-[260px] flex-col items-center justify-center px-6 py-12 text-center"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-evo-neutral-soft text-evo-secondary"><GitCommitHorizontal aria-hidden="true" className="h-5 w-5" /></span><h2 className="mt-3 font-headline text-base font-semibold text-evo-text">{title}</h2><p className="mt-1 max-w-sm text-sm leading-[18px] text-evo-secondary">{detail}</p>{action ? <div className="mt-4">{action}</div> : null}</div>;
}
