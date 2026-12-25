"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { can } from "@/lib/settings/permissions";
import { parseIndexEndpointResponse } from "@/lib/repositories/async-index-response";
import {
  ArrowDownWideNarrow,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Clock3,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  Layers3,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchRepository,
  type DashboardSearchSelection,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
  type DashboardWorkspaceLink,
} from "@/components/dashboard/dashboard-sidebar";
import type {
  RepositoryOverviewItem,
  RepositoryOverviewWorkspace,
} from "@/lib/services/repository-overview-service";
import type { DashboardInvestigation, DashboardNotification } from "@/components/dashboard/dashboard-data";

type RepositoryFilter = "all" | "ready" | "indexing" | "attention";
type RepositorySort = "recent" | "name-asc" | "name-desc";

const filterLabels: ReadonlyArray<{ id: RepositoryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready" },
  { id: "indexing", label: "Indexing" },
  { id: "attention", label: "Needs attention" },
];

function relativeTime(value: string | null): string {
  if (!value) return "Not indexed";
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
}

function formatCommit(commit: string | null): string {
  return commit ? commit.slice(0, 7) : "Not indexed";
}

function needsAttention(repository: RepositoryOverviewItem): boolean {
  return repository.indexingStatus === "FAILED"
    || repository.indexingStatus === "PENDING"
    || repository.isOutOfDate
    || repository.graphAlignment === "mismatched";
}

function mostRecentRepositoryId(repositories: readonly RepositoryOverviewItem[]): string | null {
  return [...repositories].sort((left, right) => new Date(right.activityAt).getTime() - new Date(left.activityAt).getTime())[0]?.id ?? null;
}

function RepositoryStatusBadge({ repository, busy = false }: { repository: RepositoryOverviewItem; busy?: boolean }) {
  if (busy || repository.indexingStatus === "INDEXING") {
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#c9c8ff] bg-[#f2f1ff] px-3 py-1.5 text-xs font-medium text-[#3029c9]" aria-label="Indexing. Completion percentage is not recorded."><RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />Indexing</span>;
  }
  if (repository.indexingStatus === "READY" && repository.isOutOfDate) {
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#ffdc81] bg-[#fff9e9] px-3 py-1.5 text-xs font-medium text-[#9a4700]"><CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />Out of date</span>;
  }
  if (repository.indexingStatus === "READY" && repository.graphAlignment === "mismatched") {
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#ffdc81] bg-[#fff9e9] px-3 py-1.5 text-xs font-medium text-[#9a4700]"><CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />Index mismatch</span>;
  }
  if (repository.indexingStatus === "READY") {
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#9eebca] bg-[#effcf6] px-3 py-1.5 text-xs font-medium text-[#087858]"><CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />Ready</span>;
  }
  if (repository.indexingStatus === "FAILED") {
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#ffdc81] bg-[#fff9e9] px-3 py-1.5 text-xs font-medium text-[#9a4700]"><CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />Index failed</span>;
  }
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#dedde8] bg-[#f5f4f9] px-3 py-1.5 text-xs font-medium text-[#626176]"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />Not indexed</span>;
}

function RepositoryRow({
  repository,
  selected,
  busy,
}: {
  repository: RepositoryOverviewItem;
  selected: boolean;
  busy: boolean;
}) {
  const detailHref = `/workspaces/${encodeURIComponent(repository.workspaceId)}/repositories/${encodeURIComponent(repository.id)}`;
  return (
    <div
      className={`group relative grid min-h-[98px] w-full grid-cols-1 items-center gap-x-4 gap-y-3 border-b border-[#e7e6ef] px-4 py-4 text-left transition-[background-color,box-shadow] duration-150 last:border-b-0 focus-within:z-10 focus-within:ring-2 focus-within:ring-inset focus-within:ring-[#3730d5] sm:grid-cols-[minmax(0,1fr)_auto_72px_auto] sm:px-5 ${selected ? "bg-[#f5f5fa] shadow-[inset_3px_0_0_#2a2fc9]" : "bg-white hover:bg-[#faf9fd]"}`}
    >
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <Link
            href={detailHref}
            className="truncate text-[11px] leading-4 text-[#67677e] after:absolute after:inset-0 focus-visible:outline-none"
          >
            {repository.owner} <span className="px-0.5 text-[#a4a3b2]">/</span>{" "}
            <span className={`text-[17px] font-semibold tracking-[-0.02em] transition-colors group-hover:text-[#2727bd] ${selected ? "text-[#2727bd]" : "text-[#191925]"}`}>
              {repository.name}
            </span>
          </Link>
          <CategoryDots repository={repository} />
        </span>
        <span className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#626176]">
          <span className="inline-flex items-center gap-1"><GitBranch aria-hidden="true" className="h-3.5 w-3.5" /><code className="font-rt-mono">{repository.branch ?? repository.defaultBranch}</code></span>
          <span className="inline-flex items-center gap-1.5"><GitCommitHorizontal aria-hidden="true" className="h-3.5 w-3.5" /><code className="font-rt-mono">{formatCommit(repository.commit)}</code></span>
          <span className="inline-flex items-center gap-1"><FileCode2 aria-hidden="true" className="h-3.5 w-3.5" />{repository.indexedFileCount === null ? "Files unavailable" : `${repository.indexedFileCount.toLocaleString()} files`}</span>
        </span>
      </span>
      <span className="flex items-center justify-between gap-3 sm:justify-self-end"><RepositoryStatusBadge repository={repository} busy={busy} /><span className="text-xs text-[#67677e] sm:hidden">{relativeTime(repository.activityAt)}</span></span>
      <span className="hidden text-right text-xs text-[#67677e] sm:block">{relativeTime(repository.activityAt)}</span>
      <Link
        href={detailHref}
        className="relative z-10 inline-flex items-center gap-1 justify-self-start whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-[#5d5c70] transition-colors hover:text-[#2a2fc9] group-hover:text-[#2a2fc9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] sm:justify-self-end sm:opacity-80 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
      >
        View Details
        <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

function CategoryDots({ repository }: { repository: RepositoryOverviewItem }) {
  const categories = repository.moduleCategories;
  if (!categories) return null;
  const present = ARCHITECTURE_CATEGORIES.filter((category) => categories[category.id] > 0);
  if (!present.length) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1" aria-label="Architecture categories">
      {present.map((category) => (
        <span key={category.id} title={`${category.label}: ${categories[category.id].toLocaleString()}`} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: category.color }} />
      ))}
    </span>
  );
}

function RepositoryToolbar({
  query,
  onQueryChange,
  filter,
  onFilterChange,
  sort,
  onSortChange,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  filter: RepositoryFilter;
  onFilterChange: (value: RepositoryFilter) => void;
  sort: RepositorySort;
  onSortChange: (value: RepositorySort) => void;
}) {
  return (
    <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center">
      <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-[#d9d8e5] bg-white px-3.5 text-[#68677c] shadow-[0_1px_2px_rgba(20,19,31,0.03)] transition-[border-color,box-shadow] focus-within:border-[#8585ef] focus-within:shadow-[0_0_0_3px_rgba(42,47,201,0.10)]">
        <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="sr-only">Search repositories</span>
        <input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Search repositories..." className="min-w-0 flex-1 bg-transparent text-sm text-[#191925] outline-none placeholder:text-[#85849a]" />
        {query ? <button type="button" onClick={() => onQueryChange("")} aria-label="Clear repository search" className="rounded p-0.5 text-[#88879a] hover:bg-[#f0eff6] hover:text-[#242431]">×</button> : null}
      </label>

      <div role="group" aria-label="Filter repositories by status" className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-xl border border-[#e4e2ee] bg-[#efedf7] p-1">
        {filterLabels.map((item) => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => onFilterChange(item.id)} className={`min-h-8 shrink-0 rounded-lg px-3 text-xs font-medium transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] ${filter === item.id ? "bg-white text-[#20202c] shadow-[0_1px_3px_rgba(20,19,31,0.10)]" : "text-[#626176] hover:bg-white/60 hover:text-[#242431]"}`}>{item.label}</button>)}
      </div>

      <label className="flex h-10 shrink-0 items-center gap-2 rounded-xl border border-[#e4e2ee] bg-white px-3 text-xs font-medium text-[#555469] shadow-[0_1px_2px_rgba(20,19,31,0.03)] focus-within:border-[#8585ef] focus-within:ring-2 focus-within:ring-[#2a2fc9]/10">
        <ArrowDownWideNarrow aria-hidden="true" className="h-3.5 w-3.5" />
        <span className="sr-only">Sort repositories</span>
        <select value={sort} onChange={(event) => onSortChange(event.target.value as RepositorySort)} className="max-w-[145px] cursor-pointer appearance-none bg-transparent outline-none">
          <option value="recent">Recent activity</option>
          <option value="name-asc">Name A–Z</option>
          <option value="name-desc">Name Z–A</option>
        </select>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-[#77768c]" />
      </label>
    </div>
  );
}

function Metric({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return <div className="flex items-center justify-between gap-3 text-sm"><dt className="text-[#626176]">{label}</dt><dd className={`text-right text-[#191925] ${mono ? "font-rt-mono text-xs" : "font-medium"}`}>{value}</dd></div>;
}

const ARCHITECTURE_CATEGORIES = [
  { id: "api", label: "API", color: "#38BDF8" },
  { id: "service", label: "Service", color: "#7D84FF" },
  { id: "data", label: "Data", color: "#34D399" },
  { id: "ui", label: "UI", color: "#FBBF24" },
] as const;

function ModuleOverview({ repository }: { repository: RepositoryOverviewItem }) {
  const categories = repository.moduleCategories;
  const total = categories ? categories.api + categories.service + categories.data + categories.ui : 0;
  const indexed = repository.indexedFileCount !== null;
  const [grown, setGrown] = useState(false);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setGrown(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const summary = !categories
    ? indexed
      ? `${repository.moduleNodeCount.toLocaleString()} module nodes are indexed. The graph does not classify them as UI, API, service, or data, so those proportions are unavailable.`
      : "Category proportions appear only when the index stores UI, API, service, and data classifications."
    : total === 0
      ? "This index has no UI, API, service, or data modules yet."
      : `Module mix across ${total.toLocaleString()} classified modules.`;

  return (
    <section className="border-b border-[#e5e3ee] pb-4" aria-labelledby="module-overview-heading">
      <h3 id="module-overview-heading" className="text-xs font-semibold uppercase tracking-[0.11em] text-[#5d5c70]">Module overview</h3>
      <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-[#ecebf2]" role="img" aria-label={summary}>
        {categories && total > 0 ? ARCHITECTURE_CATEGORIES.map((category) => (
          <span
            key={category.id}
            className="module-segment h-full"
            style={{ width: grown ? `${(categories[category.id] / total) * 100}%` : "0%", backgroundColor: category.color }}
          />
        )) : null}
      </div>
      <dl className="mt-3 grid grid-cols-4 gap-2">
        {ARCHITECTURE_CATEGORIES.map((category) => (
          <div key={category.id}>
            <dt className="flex items-center gap-1.5 text-[11px] text-[#626176]"><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${categories ? "" : "opacity-40"}`} style={{ backgroundColor: category.color }} />{category.label}</dt>
            <dd className="mt-0.5 font-rt-mono text-xs text-[#14131f]">{categories ? categories[category.id].toLocaleString() : "—"}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs leading-5 text-[#626176]">{summary}</p>
    </section>
  );
}

function indexingInformation(repository: RepositoryOverviewItem): string {
  const branch = repository.branch ?? repository.defaultBranch;
  const commit = formatCommit(repository.commit);
  if (repository.indexingStatus === "INDEXING") {
    return `An index run is in progress for ${repository.fullName}. The latest stored commit is ${commit} on ${branch}. The indexer does not record a completion percentage.`;
  }
  if (repository.indexingStatus === "FAILED") {
    const detail = repository.indexingError ?? repository.revisionErrorMessage;
    const reason = detail ? ` ${detail}` : "";
    return `The last index attempt failed.${reason} The stored snapshot is ${repository.commit ? `${commit} on ${branch}` : "not available"}.`;
  }
  if (repository.indexingStatus === "PENDING" || !repository.commit) {
    return "No completed index is stored yet. Start indexing to create the first repository snapshot.";
  }
  const truncationNote = repository.indexTruncated ? " The file limit was reached, so this index was truncated." : "";
  if (repository.isOutOfDate) {
    return `Indexed commit ${commit} on ${branch}, but the last checked remote branch head differs.${truncationNote} ${repository.remoteHeadCheckedAt ? `The remote head was checked ${relativeTime(repository.remoteHeadCheckedAt)}.` : "The remote head differs from the indexed revision."}`;
  }
  const remoteFreshness = repository.remoteHeadCheckedAt
    ? `The remote branch head was last checked ${relativeTime(repository.remoteHeadCheckedAt)} and matched the indexed revision.`
    : "Remote-head freshness is unknown because no remote head check is stored.";
  if (repository.graphAlignment === "matched") {
    return `Indexed commit ${commit} on ${branch}. The stored graph and symbol index match that revision${repository.snapshotNodeCount === null ? "" : ` (${repository.snapshotNodeCount.toLocaleString()} graph nodes)`}.${truncationNote} ${remoteFreshness}`;
  }
  if (repository.graphAlignment === "mismatched") {
    return `Indexed commit ${commit} on ${branch}. The live graph has ${repository.graphNodeCount.toLocaleString()} nodes and the revision snapshot has ${repository.snapshotNodeCount?.toLocaleString() ?? "an unknown count"}, so the graph does not match the indexed revision. ${remoteFreshness}`;
  }
  return `Indexed commit ${commit} on ${branch}. No snapshot was available to confirm that the live graph still matches this revision. ${remoteFreshness}`;
}

function RepositoryInspector({
  repository,
  onStartIndexing,
  indexing,
  actionError,
}: {
  repository: RepositoryOverviewItem;
  onStartIndexing: () => void;
  indexing: boolean;
  actionError: string | null;
}) {
  const architectureHref = `/dashboard/architecture?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.fullName)}`;
  const lastIndexed = repository.lastIndexedAt ? relativeTime(repository.lastIndexedAt) : "Never";
  const branch = repository.branch ?? repository.defaultBranch;
  const indexLabel = repository.indexingStatus === "FAILED"
    ? "Retry indexing"
    : repository.indexingStatus === "PENDING"
      ? "Start indexing"
      : repository.isOutOfDate || repository.graphAlignment === "mismatched"
        ? "Update index"
        : null;
  const showIndexAction = indexLabel !== null && repository.indexingStatus !== "INDEXING";

  return (
    <aside key={repository.id} className="inspector-panel h-fit overflow-hidden rounded-2xl border border-[#e5e3ee] bg-white shadow-[0_1px_2px_rgba(20,19,31,0.04)] xl:sticky xl:top-[86px]" aria-labelledby="repository-inspector-title" aria-live="polite">
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="repository-inspector-title" className="min-w-0 break-words text-lg font-semibold tracking-[-0.02em] text-[#191925]">{repository.fullName}</h2>
          <RepositoryStatusBadge repository={repository} busy={indexing} />
        </div>
        <p className="mt-2 text-xs text-[#626176]">Branch: <code className="font-rt-mono text-[#191925]">{branch}</code> <span className="px-1.5 text-[#c2c0cf]">·</span> Indexed commit: <code className="font-rt-mono text-[#191925]">{formatCommit(repository.commit)}</code></p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Link href={`/dashboard/investigations?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.fullName)}`} className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full bg-[#2a2fc9] px-3 text-xs font-medium text-white transition-[background-color,transform,box-shadow] duration-150 hover:-translate-y-px hover:bg-[#2226ca] hover:shadow-[0_4px_12px_-5px_rgba(42,47,201,0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] focus-visible:ring-offset-2"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />Investigate</Link>
          <Link href={architectureHref} className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full border border-[#e4e2ee] bg-white px-3 text-xs font-medium text-[#242431] transition-colors duration-150 hover:border-[#c9c7d8] hover:bg-[#f8f7fb] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]">Open architecture <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" /></Link>
        </div>
        <div className="mt-2">
          <Link href={`/dashboard/search?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.fullName)}`} className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-full border border-[#e4e2ee] bg-white px-3 text-xs font-medium text-[#242431] transition-colors duration-150 hover:border-[#c9c7d8] hover:bg-[#f8f7fb] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"><Search aria-hidden="true" className="h-3.5 w-3.5 text-[#2a2fc9]" />Search in repository</Link>
        </div>
        <div className="mt-2">
          <Link href={`/dashboard/evolution?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.id)}`} className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-full border border-[#e4e2ee] bg-white px-3 text-xs font-medium text-[#242431] transition-colors duration-150 hover:border-[#c9c7d8] hover:bg-[#f8f7fb] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"><GitCommitHorizontal aria-hidden="true" className="h-3.5 w-3.5 text-[#2a2fc9]" />Evolution</Link>
        </div>
        {showIndexAction ? <div className="mt-3">
          {repository.canManage ? <button type="button" onClick={onStartIndexing} disabled={indexing} className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-full border border-[#e5e3ee] bg-[#f8f7fb] px-3 text-xs font-medium text-[#3029c9] transition-colors hover:bg-[#f0efff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] disabled:cursor-wait disabled:opacity-60">
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${indexing ? "animate-spin motion-reduce:animate-none" : ""}`} />{indexing ? "Indexing repository…" : indexLabel}
          </button> : <p className="rounded-lg bg-[#f8f7fb] px-3 py-2 text-xs leading-5 text-[#626176]">Workspace owners and admins can start or update the index.</p>}
        </div> : null}
        {actionError ? <p role="alert" className="mt-3 rounded-lg border border-[#f3b3b3] bg-[#fff5f5] px-3 py-2 text-xs leading-5 text-[#9a2b2b]">{actionError}</p> : null}
      </div>

      <section className="border-t border-[#e5e3ee] px-5 py-4" aria-labelledby="repository-intelligence-heading">
        <h3 id="repository-intelligence-heading" className="mb-3 text-xs font-semibold uppercase tracking-[0.11em] text-[#5d5c70]">Repository intelligence</h3>
        <dl className="grid grid-cols-2 gap-x-5 gap-y-2.5">
          <Metric label="Indexed files" value={repository.indexedFileCount === null ? "—" : repository.indexedFileCount.toLocaleString()} mono />
          <Metric label="Symbol nodes" value={repository.indexedFileCount === null ? "—" : repository.symbolNodeCount.toLocaleString()} mono />
          <Metric label="Module nodes" value={repository.indexedFileCount === null ? "—" : repository.moduleNodeCount.toLocaleString()} mono />
          <Metric label="Last indexed" value={lastIndexed} />
        </dl>
      </section>

      <div className="px-5">
        <ModuleOverview repository={repository} />
      </div>

      <section className="border-b border-[#e5e3ee] px-5 py-4" aria-labelledby="recent-repositories-investigations-heading">
        <h3 id="recent-repositories-investigations-heading" className="mb-2.5 text-xs font-semibold uppercase tracking-[0.11em] text-[#5d5c70]">Recent investigations</h3>
        {repository.investigations.length ? <ul className="space-y-3">
          {repository.investigations.map((investigation) => <li key={investigation.id}>
            <Link href={`/dashboard/investigations/${investigation.id}`} className="group block rounded-lg outline-none transition-colors hover:bg-[#f8f7fb] focus-visible:ring-2 focus-visible:ring-[#2a2fc9]">
              <span className="block text-[13px] font-medium leading-5 text-[#191925] group-hover:text-[#2727bd]">{investigation.title}</span>
              <span className="mt-0.5 block text-xs text-[#626176]">{investigation.evidenceCount} evidence sources · {relativeTime(investigation.updatedAt)}</span>
            </Link>
          </li>)}
        </ul> : <p className="text-xs leading-5 text-[#626176]">No investigations have been saved for this repository.</p>}
      </section>

      <section className="px-5 py-4" aria-labelledby="indexing-information-heading">
        <h3 id="indexing-information-heading" className="mb-2 text-xs font-semibold uppercase tracking-[0.11em] text-[#5d5c70]">Indexing information</h3>
        <p className="text-xs leading-5 text-[#626176]">{indexingInformation(repository)}</p>
        {repository.lastIndexedAt ? <p className="mt-1.5 text-[11px] text-[#85849a]">Last completed index: {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(repository.lastIndexedAt))}</p> : null}
      </section>
    </aside>
  );
}

export function RepositoriesDashboard({
  user,
  workspaces,
  workspace,
  initialRepositories,
  fontClassName,
  loadError = null,
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  workspace: RepositoryOverviewWorkspace | null;
  initialRepositories: readonly RepositoryOverviewItem[];
  fontClassName: string;
  loadError?: string | null;
}) {
  const router = useRouter();
  const [repoOverrides, setRepoOverrides] = useState<Record<string, RepositoryOverviewItem>>({});
  const [selectedRepositoryId, setSelectedRepositoryId] = useState<string | null>(() => mostRecentRepositoryId(initialRepositories));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RepositoryFilter>("all");
  const [sort, setSort] = useState<RepositorySort>("recent");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [indexingRepositoryId, setIndexingRepositoryId] = useState<string | null>(null);
  const [activeJobsByRepo, setActiveJobsByRepo] = useState<Record<string, { workspaceId: string; jobId: string }>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [pageMessage, setPageMessage] = useState<string | null>(null);

  const repositories = useMemo(
    () => initialRepositories.map((repository) => {
      const override = repoOverrides[repository.id];
      if (!override) return repository;
      return new Date(override.updatedAt).getTime() >= new Date(repository.updatedAt).getTime()
        ? override
        : repository;
    }),
    [initialRepositories, repoOverrides],
  );

  useEffect(() => {
    function onGlobalKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === "Escape") setMobileSidebarOpen(false);
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, []);

  useEffect(() => {
    if (!pageMessage) return;
    const timeout = window.setTimeout(() => setPageMessage(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [pageMessage]);

  const hasActiveJobs = Object.keys(activeJobsByRepo).length > 0;
  useEffect(() => {
    if (!hasActiveJobs) return;
    const entries = Object.entries(activeJobsByRepo);
    const interval = window.setInterval(() => {
      for (const [repoId, ref] of entries) {
        void fetch(`/api/workspaces/${ref.workspaceId}/repositories/${repoId}/jobs/${ref.jobId}`, {
          method: "GET",
          cache: "no-store",
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((payload: { job?: { status?: string; lastError?: string | null } } | null) => {
            const status = payload?.job?.status;
            if (status && status !== "PENDING" && status !== "PROCESSING") {
              setActiveJobsByRepo((current) => {
                const next = { ...current };
                delete next[repoId];
                return next;
              });
              setRepoOverrides((current) => {
                const next = { ...current };
                delete next[repoId];
                return next;
              });
              if (status === "FAILED" && payload?.job?.lastError) {
                setActionError(payload.job.lastError);
              }
              router.refresh();
            }
          })
          .catch(() => {});
      }
    }, 2000);
    return () => window.clearInterval(interval);
  }, [activeJobsByRepo, hasActiveJobs, router]);

  const hasIndexingRepository = repositories.some((repository) => repository.indexingStatus === "INDEXING");
  useEffect(() => {
    if (!hasIndexingRepository) return;
    const interval = window.setInterval(() => {
      router.refresh();
    }, 3000);
    return () => window.clearInterval(interval);
  }, [hasIndexingRepository, router]);

  const resolvedSelectedRepositoryId = useMemo(() => {
    if (selectedRepositoryId && repositories.some((repository) => repository.id === selectedRepositoryId)) {
      return selectedRepositoryId;
    }
    return mostRecentRepositoryId(repositories);
  }, [selectedRepositoryId, repositories]);
  const selectedRepository = repositories.find((repository) => repository.id === resolvedSelectedRepositoryId) ?? null;
  const sortedRepositories = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = repositories.filter((repository) => {
      const matchesQuery = !normalizedQuery || `${repository.name} ${repository.owner} ${repository.fullName} ${repository.branch ?? repository.defaultBranch}`.toLowerCase().includes(normalizedQuery);
      const matchesFilter = filter === "all"
        || (filter === "ready" && repository.indexingStatus === "READY" && !repository.isOutOfDate && repository.graphAlignment !== "mismatched")
        || (filter === "indexing" && repository.indexingStatus === "INDEXING")
        || (filter === "attention" && needsAttention(repository));
      return matchesQuery && matchesFilter;
    });
    return filtered.sort((left, right) => {
      if (sort === "name-asc") return left.fullName.localeCompare(right.fullName);
      if (sort === "name-desc") return right.fullName.localeCompare(left.fullName);
      const byActivity = new Date(right.activityAt).getTime() - new Date(left.activityAt).getTime();
      return byActivity || left.fullName.localeCompare(right.fullName);
    });
  }, [repositories, query, filter, sort]);

  const readyCount = repositories.filter((repository) => repository.indexingStatus === "READY" && !repository.isOutOfDate && repository.graphAlignment !== "mismatched").length;
  const indexingCount = repositories.filter((repository) => repository.indexingStatus === "INDEXING").length;
  const outOfDateCount = repositories.filter((repository) => repository.isOutOfDate).length;
  const failedCount = repositories.filter((repository) => repository.indexingStatus === "FAILED").length;
  const notIndexedCount = repositories.filter((repository) => repository.indexingStatus === "PENDING").length;
  const indexedCount = repositories.filter((repository) => repository.indexedFileCount !== null).length;
  const canAddRepository = workspace ? can(workspace.role, "MANAGE_GITHUB_REPOSITORIES") : false;
  const addRepositoryHref = canAddRepository && workspace ? `/dashboard/repositories/new?workspace=${encodeURIComponent(workspace.id)}` : "/workspaces";
  const sidebarRepos = repositories.map((repository) => ({ id: repository.id, fullName: repository.fullName }));
  const searchRepositories: DashboardSearchRepository[] = repositories.map((repository) => ({
    id: repository.id,
    owner: repository.owner,
    name: repository.name,
    fullName: repository.fullName,
    branch: repository.branch ?? repository.defaultBranch,
    commit: repository.commit,
    files: repository.indexedFileCount,
  }));
  const workspaceName = workspace?.slug ?? "Workspaces";
  const repositoryDetailHref = selectedRepository
    ? `/dashboard/architecture?workspace=${encodeURIComponent(selectedRepository.workspaceId)}&repo=${encodeURIComponent(selectedRepository.fullName)}`
    : "/dashboard/architecture";

  async function startIndexing(repository: RepositoryOverviewItem) {
    if (indexingRepositoryId === repository.id || activeJobsByRepo[repository.id]) {
      return;
    }
    setActionError(null);
    setPageMessage(null);
    setIndexingRepositoryId(repository.id);
    try {
      const response = await fetch(`/api/workspaces/${repository.workspaceId}/repositories/${repository.id}/index`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const rawPayload = await response.json().catch(() => null);
      const parsed = parseIndexEndpointResponse(response.ok, rawPayload, "Unable to index this repository.");
      if (parsed.kind === "error") {
        setActionError(parsed.message);
        return;
      }

      if (parsed.kind === "job") {
        const nowIso = new Date().toISOString();
        setRepoOverrides((current) => ({
          ...current,
          [repository.id]: {
            ...repository,
            indexingStatus: "INDEXING",
            indexingError: null,
            updatedAt: nowIso,
            activityAt: nowIso,
          },
        }));
        setActiveJobsByRepo((current) => ({
          ...current,
          [repository.id]: { workspaceId: repository.workspaceId, jobId: parsed.job.id },
        }));
        setPageMessage(
          parsed.deduplicated
            ? `Ingestion is already queued for ${repository.fullName}.`
            : `Queued ingestion for ${repository.fullName}.`,
        );
        router.refresh();
        return;
      }

      const result = parsed.indexing;
      const indexedAt = result.revision.indexedAt ?? new Date().toISOString();
      setRepoOverrides((current) => ({
        ...current,
        [repository.id]: {
          ...repository,
          indexingStatus: "READY",
          indexingError: null,
          indexTruncated: Boolean(result.truncated),
          branch: result.revision.branch,
          commit: result.revision.commitSha,
          indexedFileCount: result.discoveredFileCount,
          graphNodeCount: result.snapshot?.nodeCount ?? repository.graphNodeCount,
          snapshotNodeCount: result.snapshot?.nodeCount ?? repository.snapshotNodeCount,
          graphAlignment: result.snapshot ? "matched" : "unknown",
          revisionIndexingStatus: result.revision.indexingStatus,
          revisionErrorMessage: null,
          lastIndexedAt: result.revision.indexedAt,
          updatedAt: indexedAt,
          activityAt: indexedAt,
        },
      }));
      setPageMessage(
        result.status === "UNCHANGED"
          ? `Index is already current at ${result.revision.commitSha.slice(0, 7)}.`
          : `Indexed ${result.discoveredFileCount.toLocaleString()} files${result.truncated ? " (truncated at file limit)" : ""} in ${repository.fullName}.`,
      );
      router.refresh();
    } catch {
      setActionError("Network error while indexing this repository. Try again.");
    } finally {
      setIndexingRepositoryId(null);
    }
  }

  const notifications = useMemo<DashboardNotification[]>(() => repositories.flatMap<DashboardNotification>((repository) => {
    if (repository.indexingStatus === "INDEXING") {
      return [{ id: `indexing-${repository.id}`, title: "Indexing in progress", detail: `${repository.fullName} is indexing. Completion percentage is not recorded.`, time: relativeTime(repository.activityAt), kind: "indexing" as const }];
    }
    if (repository.indexingStatus === "FAILED") {
      return [{ id: `failed-${repository.id}`, title: "Index failed", detail: repository.indexingError ?? repository.revisionErrorMessage ?? `${repository.fullName} could not be indexed.`, time: relativeTime(repository.activityAt), kind: "indexing" as const }];
    }
    if (repository.isOutOfDate) {
      return [{ id: `stale-${repository.id}`, title: "Repository out of date", detail: `${repository.fullName} has a checked remote branch head that differs from the indexed commit.`, time: relativeTime(repository.activityAt), kind: "change" as const }];
    }
    if (repository.graphAlignment === "mismatched") {
      return [{ id: `mismatch-${repository.id}`, title: "Index mismatch", detail: `${repository.fullName} graph does not match the indexed revision snapshot.`, time: relativeTime(repository.activityAt), kind: "change" as const }];
    }
    return [];
  }), [repositories]);

  const investigationResults = useMemo<DashboardInvestigation[]>(() => repositories.flatMap((repository) => repository.investigations.map((investigation) => ({
    id: investigation.id,
    question: investigation.title,
    repository: repository.fullName,
    commit: formatCommit(repository.commit),
    evidenceCount: investigation.evidenceCount,
    lastActivity: relativeTime(investigation.updatedAt),
  }))), [repositories]);

  function openSearchSelection(selection: DashboardSearchSelection) {
    setSelectedRepositoryId(selection.repositoryId);
    setFilter("all");
    setQuery("");
    setSearchOpen(false);
    if (!selection.question) return;
    const repository = repositories.find((item) => item.id === selection.repositoryId);
    const investigation = repository?.investigations.find((item) => item.title === selection.question);
    if (repository && investigation) {
      router.push(`/dashboard/investigations/${investigation.id}`);
    }
  }

  const mobileMenu = <button type="button" aria-label="Open navigation" onClick={() => setMobileSidebarOpen(true)} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#626278] transition-colors hover:bg-[#f0eff7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] lg:hidden"><Menu aria-hidden="true" className="h-5 w-5" /></button>;

  return (
    <div className={`dashboard-page min-h-screen bg-[#f7f7fa] text-[#14131f] ${fontClassName}`}>
      <DashboardSidebar
        user={user}
        repositories={sidebarRepos}
        selectedRepository={selectedRepository}
        workspaces={workspaces}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={repositoryDetailHref}
        activeItem="repositories"
        workspaceName={workspace?.name ?? "No workspace"}
        workspaceId={workspace?.id}
        isDemoWorkspace={false}
        evolutionHref={`/dashboard/evolution?workspace=${encodeURIComponent(workspace?.id ?? "")}${selectedRepository ? `&repo=${encodeURIComponent(selectedRepository.id)}` : ""}`}
        onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(repository) => { setSelectedRepositoryId(repository.id); setActionError(null); }}
      />

      <div className={`min-h-screen transition-[padding] duration-200 ${sidebarCollapsed ? "lg:pl-[76px]" : "lg:pl-[300px]"}`}>
        <DashboardHeader user={user} workspaceName={workspaceName} pageTitle="Repositories" onOpenSearch={() => setSearchOpen(true)} mobileMenuButton={mobileMenu} notifications={notifications} />
        <main className="mx-auto w-full max-w-[1500px] px-4 pb-12 pt-7 sm:px-7 sm:pt-8 xl:px-12">
          <header className="mb-7 flex flex-col gap-4 border-b border-[#e5e3ee] pb-5 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="font-headline text-[32px] font-semibold leading-[1.15] tracking-[-0.035em] text-[#14131f] sm:text-[40px]">Repositories</h1>
              <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-[#5d5c70]">
                <span className="font-rt-mono text-[13px]">{indexedCount} / {repositories.length}</span> repositories indexed <span aria-hidden="true">·</span> {readyCount} ready <span aria-hidden="true">·</span> {indexingCount} indexing <span aria-hidden="true">·</span> {outOfDateCount} out of date
                {failedCount > 0 ? <><span aria-hidden="true">·</span> {failedCount} failed</> : null}
                {notIndexedCount > 0 ? <><span aria-hidden="true">·</span> {notIndexedCount} not indexed</> : null}
              </p>
            </div>
            <Link href={addRepositoryHref} className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-xl bg-[#2a2fc9] px-5 text-sm font-medium text-white shadow-[0_2px_5px_rgba(42,47,201,0.16)] transition-[background-color,transform,box-shadow] duration-150 hover:-translate-y-px hover:bg-[#2226ca] hover:shadow-[0_7px_16px_-8px_rgba(42,47,201,0.48)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] focus-visible:ring-offset-2 sm:self-auto"><Plus aria-hidden="true" className="h-4 w-4" />{canAddRepository ? "Add repository" : "Manage workspaces"}</Link>
          </header>

          {loadError ? <div role="alert" className="mb-4 rounded-xl border border-[#f3b3b3] bg-[#fff5f5] px-4 py-3 text-sm text-[#9a2b2b]">{loadError}</div> : null}

          <div className="grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,13fr)_minmax(300px,7fr)] xl:gap-8">
            <section className="min-w-0" aria-label="Repository collection">
              <RepositoryToolbar query={query} onQueryChange={setQuery} filter={filter} onFilterChange={setFilter} sort={sort} onSortChange={setSort} />
              <div className="mt-5 overflow-hidden rounded-2xl border border-[#e5e3ee] bg-white shadow-[0_1px_2px_rgba(20,19,31,0.04)]">
                {sortedRepositories.length ? sortedRepositories.map((repository) => <RepositoryRow key={repository.id} repository={repository} selected={selectedRepository?.id === repository.id} busy={indexingRepositoryId === repository.id} />) : (
                  <div className="px-6 py-14 text-center">
                    <GitFork aria-hidden="true" className="mx-auto h-6 w-6 text-[#85849a]" />
                    <p className="mt-3 text-sm font-semibold text-[#242431]">{repositories.length ? "No repositories match these filters" : "No repositories in this workspace yet"}</p>
                    <p className="mt-1 text-xs leading-5 text-[#6d6c82]">{repositories.length ? "Try another name or status filter." : "Add a GitHub repository through the existing workspace import flow."}</p>
                    {repositories.length ? (query || filter !== "all" ? <button type="button" onClick={() => { setQuery(""); setFilter("all"); }} className="mt-4 inline-flex min-h-9 items-center rounded-full border border-[#e4e2ee] bg-white px-4 text-xs font-medium text-[#242431] transition-colors hover:bg-[#f8f7fb] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]">Reset filters</button> : null) : <Link href={addRepositoryHref} className="mt-4 inline-flex min-h-9 items-center gap-2 rounded-full bg-[#2a2fc9] px-4 text-xs font-medium text-white hover:bg-[#2226ca]"><Plus aria-hidden="true" className="h-3.5 w-3.5" />Add repository</Link>}
                  </div>
                )}
              </div>
              <p className="mt-3 text-xs text-[#7a798d]">Showing {sortedRepositories.length} of {repositories.length} repositories in {workspace?.name ?? "your account"}.</p>
            </section>

            {selectedRepository ? <RepositoryInspector repository={selectedRepository} onStartIndexing={() => void startIndexing(selectedRepository)} indexing={indexingRepositoryId === selectedRepository.id} actionError={actionError} /> : <section className="rounded-2xl border border-dashed border-[#d9d8e5] bg-white px-6 py-14 text-center"><Layers3 aria-hidden="true" className="mx-auto h-6 w-6 text-[#85849a]" /><h2 className="mt-3 text-sm font-semibold text-[#242431]">Select a repository</h2><p className="mt-1 text-xs text-[#6d6c82]">Repository intelligence and index status will appear here.</p></section>}
          </div>
        </main>
      </div>

      {pageMessage ? <div role="status" className="fixed bottom-4 right-4 z-50 flex max-w-sm items-start gap-3 rounded-xl border border-[#aee8ce] bg-white px-4 py-3 text-sm text-[#087858] shadow-[0_12px_32px_-16px_rgba(20,19,31,0.35)]"><span className="min-w-0 flex-1">{pageMessage}</span><button type="button" aria-label="Dismiss notification" onClick={() => setPageMessage(null)} className="rounded text-[#087858] hover:bg-[#effcf6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087858]">×</button></div> : null}

      <DashboardSearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onChoose={openSearchSelection}
        repositoryResults={searchRepositories}
        investigationResults={investigationResults}
        symbolResults={[]}
      />
    </div>
  );
}
