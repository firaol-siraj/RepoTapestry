"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  Command,
  FileCode2,
  GitCompareArrows,
  GitCommitHorizontal,
  GitFork,
  History,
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
import type { RepositoryRevisionListItem, ListRepositoryRevisionsResult } from "@/lib/services/indexing-service";
import type { RepositoryEvolutionRevisionDetail, EvolutionGraphChange, EvolutionGraphState } from "@/lib/services/repository-evolution-service";

interface EvolutionRepository {
  readonly id: string;
  readonly fullName: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly revisionCount: number;
}

interface EvolutionWorkspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
}

type RevisionPagination = ListRepositoryRevisionsResult["pagination"];
type RangeFilter = "14d" | "30d" | "loaded";

const baseButton = "inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#E5E3EE] bg-white px-2.5 py-1.5 text-xs font-medium text-[#14131F] transition-colors duration-150 hover:border-[#C8C6D8] hover:bg-[#FAF9FD] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] disabled:cursor-not-allowed disabled:opacity-50";
const eyebrow = "text-[11px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]";
const mono = "font-rt-mono text-[11px] leading-4 text-[#5D5C70] tabular-nums";

function shortSha(value: string): string {
  return value.slice(0, 7);
}

function relativeTime(value: string | null): string {
  if (!value) return "Time unavailable";
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "1d ago";
  if (days < 30) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
}

function dateGroup(value: string | null): { key: string; label: string } {
  if (!value) return { key: "unknown", label: "DATE NOT RECORDED" };
  const date = new Date(value);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const delta = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  const label = delta === 0
    ? `TODAY · ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date)}`
    : delta === 1
      ? `YESTERDAY · ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date)}`
      : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date).toUpperCase();
  return { key: `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`, label };
}

function revisionTitle(revision: RepositoryRevisionListItem): string {
  return revision.message?.split(/\r?\n/)[0]?.trim() || "Commit message unavailable";
}

function revisionDescription(revision: RepositoryRevisionListItem): string {
  const messageLines = revision.message?.split(/\r?\n/).slice(1).join(" ").trim();
  if (messageLines) return messageLines;
  const changes = revision.changeCounts.total;
  if (changes) return `${changes} indexed graph ${changes === 1 ? "change" : "changes"}${revision.modules.length ? ` across ${revision.modules.length} ${revision.modules.length === 1 ? "module" : "modules"}` : ""}.`;
  return revision.indexingStatus === "READY" ? "No graph changes were recorded for this revision." : "Graph changes are not available for this revision.";
}

function stateDescription(state: EvolutionGraphState, entityKey: string): string {
  const name = state.qualifiedName || state.name || entityKey;
  const kind = state.kind ? `${state.kind.toLowerCase()} ` : "";
  const path = state.filePath ? ` · ${state.filePath}${state.startLine ? `:${state.startLine}${state.endLine && state.endLine !== state.startLine ? `-${state.endLine}` : ""}` : ""}` : "";
  return `${kind}${name}${path}`;
}

function groupRevisions(revisions: readonly RepositoryRevisionListItem[]) {
  const groups = new Map<string, { label: string; revisions: RepositoryRevisionListItem[] }>();
  for (const revision of revisions) {
    const group = dateGroup(revision.committedAt ?? revision.createdAt);
    const current = groups.get(group.key) ?? { label: group.label, revisions: [] };
    current.revisions.push(revision);
    groups.set(group.key, current);
  }
  return [...groups.values()];
}

export function RepositoryEvolutionDashboard({
  user,
  workspaces,
  workspace,
  repositories,
  repositoryId,
  revisions: initialRevisions,
  pagination: initialPagination,
  selectedRevisionId: initialSelectedRevisionId,
  initialDetail,
  loadError,
  fontClassName,
  referenceTime,
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  workspace: EvolutionWorkspace | null;
  repositories: readonly EvolutionRepository[];
  repositoryId: string | null;
  revisions: readonly RepositoryRevisionListItem[];
  pagination: RevisionPagination | null;
  selectedRevisionId: string | null;
  initialDetail: RepositoryEvolutionRevisionDetail | null;
  loadError: string | null;
  fontClassName: string;
  referenceTime: number;
}) {
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [revisions, setRevisions] = useState<RepositoryRevisionListItem[]>([...initialRevisions]);
  const [pagination, setPagination] = useState<RevisionPagination | null>(initialPagination);
  const [selectedRevisionId, setSelectedRevisionId] = useState(initialSelectedRevisionId);
  const [detail, setDetail] = useState<RepositoryEvolutionRevisionDetail | null>(initialDetail);
  const [detailLoading, setDetailLoading] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [loadMessage, setLoadMessage] = useState(loadError);
  const [range, setRange] = useState<RangeFilter>("14d");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpQuery, setJumpQuery] = useState("");
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareBaseId, setCompareBaseId] = useState("");
  const [compareHeadId, setCompareHeadId] = useState("");

  const selectedRepository = repositories.find((repo) => repo.id === repositoryId) ?? null;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setJumpOpen(true);
      }
      if (event.key === "Escape") {
        setJumpOpen(false);
        setCompareOpen(false);
        setMobileSidebarOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const timeFilteredRevisions = useMemo(() => {
    if (range === "loaded") return revisions;
    const days = range === "14d" ? 14 : 30;
    const threshold = referenceTime - days * 86_400_000;
    return revisions.filter((revision) => {
      const timestamp = revision.committedAt ?? revision.createdAt;
      return new Date(timestamp).getTime() >= threshold;
    });
  }, [range, revisions, referenceTime]);

  const moduleOptions = useMemo(() => [...new Set(timeFilteredRevisions.flatMap((revision) => revision.modules))].sort((a, b) => a.localeCompare(b)), [timeFilteredRevisions]);
  const visibleRevisions = moduleFilter === "all"
    ? timeFilteredRevisions
    : timeFilteredRevisions.filter((revision) => revision.modules.includes(moduleFilter));
  const timelineGroups = useMemo(() => groupRevisions(visibleRevisions), [visibleRevisions]);
  const jumpResults = useMemo(() => {
    const query = jumpQuery.trim().toLowerCase();
    return revisions.filter((revision) => !query || `${revision.message ?? ""} ${revision.commitSha} ${revision.authorName ?? ""} ${revision.branch ?? ""}`.toLowerCase().includes(query)).slice(0, 8);
  }, [jumpQuery, revisions]);

  const moduleCount = new Set(revisions.flatMap((revision) => revision.modules)).size;
  const graphChangeCount = revisions.reduce((sum, revision) => sum + revision.changeCounts.total, 0);
  const dependencyChangeCount = revisions.reduce((sum, revision) => sum + revision.dependencyChangeCount, 0);
  const currentRevision = revisions.find((revision) => revision.id === selectedRevisionId) ?? revisions[0] ?? null;
  const headSha = detail?.revision.commitSha ?? currentRevision?.commitSha ?? "";
  const repoHref = workspace && selectedRepository
    ? `/dashboard/evolution?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(selectedRepository.id)}`
    : "/dashboard/evolution";
  const architectureHref = workspace && selectedRepository
    ? `/dashboard/architecture?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(selectedRepository.fullName)}${headSha ? `&ref=${encodeURIComponent(headSha)}` : ""}`
    : "/dashboard/architecture";
  const investigationHref = workspace && selectedRepository && headSha
    ? `/dashboard/investigations?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(selectedRepository.fullName)}&q=${encodeURIComponent(`Explain the architecture impact of commit ${shortSha(headSha)}.`)}`
    : "/dashboard/investigations";
  const currentIndex = currentRevision ? revisions.findIndex((revision) => revision.id === currentRevision.id) : -1;
  const olderRevision = currentIndex >= 0 ? revisions[currentIndex + 1] ?? revisions[currentIndex - 1] ?? null : null;
  const comparisonBase = revisions.find((revision) => revision.id === compareBaseId) ?? olderRevision;
  const comparisonHead = revisions.find((revision) => revision.id === compareHeadId) ?? currentRevision;
  const compareHref = comparisonBase && comparisonHead && selectedRepository
    ? `https://github.com/${selectedRepository.fullName}/compare/${encodeURIComponent(comparisonBase.commitSha)}...${encodeURIComponent(comparisonHead.commitSha)}`
    : null;
  const commitHref = detail
    ? `https://github.com/${detail.repository.fullName}/commit/${encodeURIComponent(detail.revision.commitSha)}`
    : null;

  async function selectRevision(revision: RepositoryRevisionListItem) {
    if (!workspace || !repositoryId) return;
    setSelectedRevisionId(revision.id);
    setDetail(null);
    setDetailLoading(true);
    setLoadMessage(null);
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/repositories/${encodeURIComponent(repositoryId)}/evolution/${encodeURIComponent(revision.id)}`, { cache: "no-store" });
      const payload = await response.json() as RepositoryEvolutionRevisionDetail | { error?: { message?: string } };
      if (!response.ok || !("revision" in payload)) {
        throw new Error("error" in payload ? payload.error?.message ?? "Unable to load this revision." : "Unable to load this revision.");
      }
      setDetail(payload);
    } catch (error) {
      setLoadMessage(error instanceof Error ? error.message : "Unable to load this revision.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function loadOlder() {
    if (!workspace || !repositoryId || !pagination?.hasNextPage || listLoading) return;
    setListLoading(true);
    setLoadMessage(null);
    try {
      const nextPage = pagination.page + 1;
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/repositories/${encodeURIComponent(repositoryId)}/revisions?page=${nextPage}&perPage=${pagination.perPage}`, { cache: "no-store" });
      const payload = await response.json() as ListRepositoryRevisionsResult | { error?: { message?: string } };
      if (!response.ok || !("revisions" in payload)) {
        throw new Error("error" in payload ? payload.error?.message ?? "Unable to load older revisions." : "Unable to load older revisions.");
      }
      setRevisions((current) => [...current, ...payload.revisions]);
      setPagination(payload.pagination);
    } catch (error) {
      setLoadMessage(error instanceof Error ? error.message : "Unable to load older revisions.");
    } finally {
      setListLoading(false);
    }
  }

  function selectRepository(nextRepository: { id: string; fullName: string }) {
    if (!workspace) return;
    router.push(`/dashboard/evolution?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(nextRepository.id)}`);
  }

  function goToRevision(revision: RepositoryRevisionListItem) {
    setJumpOpen(false);
    setJumpQuery("");
    void selectRevision(revision);
  }

  const notifications: readonly DashboardNotification[] = [];

  return (
    <div className={`dashboard-page h-screen overflow-hidden bg-[#F7F7FA] text-[#14131F] ${fontClassName}`}>
      <DashboardSidebar
        user={user}
        repositories={repositories}
        selectedRepository={selectedRepository}
        workspaces={workspaces}
        workspaceId={workspace?.id}
        workspaceName={workspace?.slug ?? "Workspace"}
        isDemoWorkspace={false}
        activeItem="evolution"
        evolutionHref={repoHref}
        investigationsHref={workspace ? `/dashboard/investigations?workspace=${encodeURIComponent(workspace.id)}` : "/dashboard/investigations"}
        architectureHref={architectureHref}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={selectRepository}
      />

      <div className={`flex h-screen min-w-0 flex-col transition-[padding] duration-200 ${sidebarCollapsed ? "lg:pl-16" : "lg:pl-[300px]"}`}>
        <DashboardHeader
          user={user}
          onOpenSearch={() => setJumpOpen(true)}
          workspaceName={workspace?.slug ?? "acme-eng"}
          subBreadcrumb={selectedRepository?.fullName ?? undefined}
          pageTitle="Evolution"
          notifications={notifications}
          compactSearch
          compact
          showAccountControls={false}
          searchLabel="Jump to a commit"
          mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileSidebarOpen(true)} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[#626278] transition-colors hover:bg-[#F0EFF7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] lg:hidden"><Menu aria-hidden="true" className="h-4 w-4" /></button>}
          rightUtilityExtra={(
            <>
              {selectedRepository ? <span className="hidden max-w-[300px] truncate rounded-xl border border-[#E5E3EE] bg-[#F8F7FC] px-2 py-1 font-rt-mono text-[10px] text-[#454555] xl:inline-flex">{selectedRepository.fullName} · {detail?.revision.branch ?? selectedRepository.defaultBranch} · {headSha ? shortSha(headSha) : "no revision"}</span> : null}
              <button type="button" className={`${baseButton} hidden sm:inline-flex`} onClick={() => { setCompareBaseId(olderRevision?.id ?? ""); setCompareHeadId(currentRevision?.id ?? ""); setCompareOpen(true); }} disabled={revisions.length < 2}>
                <GitCompareArrows aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />Compare revisions
              </button>
            </>
          )}
        />

        <section aria-label="Evolution overview" className="flex min-h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[#E5E3EE] bg-white px-4 py-2 lg:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5D5C70]">
            <Stat value={String(pagination?.totalCount ?? selectedRepository?.revisionCount ?? 0)} label="revisions stored" />
            <span aria-hidden="true" className="hidden text-[#B6B4C4] sm:inline">·</span>
            <Stat value={String(graphChangeCount)} label="graph changes loaded" />
            <span aria-hidden="true" className="hidden text-[#B6B4C4] md:inline">·</span>
            <span className="hidden md:inline-flex"><Stat value={String(moduleCount)} label="modules touched" /></span>
            <span aria-hidden="true" className="hidden text-[#B6B4C4] xl:inline">·</span>
            <span className="hidden xl:inline-flex"><Stat value={String(dependencyChangeCount)} label="dependency changes" /></span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {([
              ["14d", "Last 14 days"],
              ["30d", "30 days"],
              ["loaded", "Loaded history"],
            ] as const).map(([value, label]) => (
              <button key={value} type="button" onClick={() => setRange(value)} aria-pressed={range === value} className={`rounded-xl border px-2 py-1 text-[11px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${range === value ? "border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]" : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:bg-[#FAF9FD]"}`}>{label}</button>
            ))}
          </div>
        </section>

        <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-auto p-3 sm:p-4 lg:grid-cols-12 lg:overflow-hidden lg:p-6">
          <section aria-labelledby="change-timeline-title" className="flex min-h-[520px] flex-col overflow-hidden rounded-xl border border-[#E5E3EE] bg-white lg:col-span-6 lg:min-h-0">
            <div className="shrink-0 border-b border-[#E5E3EE] px-3 py-2 sm:px-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <h1 id="change-timeline-title" className="font-headline text-base font-semibold leading-6 tracking-[-0.1px] text-[#14131F]">Change timeline</h1>
                  <span className={`${mono} hidden truncate sm:inline`}>{detail?.revision.branch ?? currentRevision?.branch ?? "branch unavailable"} · HEAD {headSha ? shortSha(headSha) : "—"}</span>
                </div>
                <span className="font-rt-mono text-[10px] text-[#77768B]">{visibleRevisions.length} shown</span>
              </div>
              <div className="mt-2 flex items-center gap-1 overflow-x-auto pb-0.5">
                <button type="button" onClick={() => setModuleFilter("all")} aria-pressed={moduleFilter === "all"} className={`shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${moduleFilter === "all" ? "border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]" : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:bg-[#FAF9FD]"}`}>All modules</button>
                {moduleOptions.slice(0, 6).map((module) => <button key={module} type="button" onClick={() => setModuleFilter(moduleFilter === module ? "all" : module)} aria-pressed={moduleFilter === module} className={`shrink-0 rounded-md border px-2 py-1 font-rt-mono text-[10px] transition-colors ${moduleFilter === module ? "border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]" : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:bg-[#FAF9FD]"}`}>{module}</button>)}
                {moduleOptions.length === 0 ? <span className="pl-1 text-[10px] text-[#89889A]">No module changes in loaded revisions</span> : null}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {loadMessage ? <div className="m-4 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">{loadMessage}</div> : null}
              {!selectedRepository ? (
                <EmptyState icon={<GitFork aria-hidden="true" className="h-5 w-5" />} title="Choose a repository" detail={repositories.length ? "Use the repository picker in the sidebar to open its revision history." : "No GitHub readable repositories are available in this workspace."} />
              ) : !revisions.length ? (
                <EmptyState icon={<History aria-hidden="true" className="h-5 w-5" />} title="No indexed revisions yet" detail="Repository evolution appears after commits have been indexed." />
              ) : visibleRevisions.length ? (
                <div className="divide-y divide-[#E5E3EE]">
                  {timelineGroups.map((group) => <div key={group.label}>
                    <div className="flex items-center justify-between border-b border-[#E5E3EE] bg-[#F5F2FF]/55 px-4 py-1.5">
                      <span className={eyebrow}>{group.label}</span>
                      <span className={mono}>{group.revisions.length} {group.revisions.length === 1 ? "commit" : "commits"}</span>
                    </div>
                    <ol className="divide-y divide-[#E5E3EE]">
                      {group.revisions.map((revision) => <li key={revision.id}>
                        <button type="button" onClick={() => void selectRevision(revision)} aria-current={revision.id === selectedRevisionId ? "true" : undefined} className={`flex w-full flex-col gap-1 border-l-[3px] px-3 py-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2A2FC9] sm:px-4 ${revision.id === selectedRevisionId ? "border-[#2A2FC9] bg-[#F8F8FF]" : "border-transparent bg-white hover:bg-[#FAF9FD]"}`}>
                          <span className="flex min-w-0 items-start justify-between gap-2">
                            <span className="min-w-0 truncate text-[15px] font-semibold leading-5 tracking-[-0.1px] text-[#14131F]">{revisionTitle(revision)}</span>
                            <span className={`shrink-0 font-rt-mono text-[11px] tabular-nums ${revision.id === selectedRevisionId ? "text-[#2A2FC9]" : "text-[#5D5C70]"}`}>{shortSha(revision.commitSha)}</span>
                          </span>
                          <span className="line-clamp-2 text-xs leading-[18px] text-[#5D5C70]">{revisionDescription(revision)}</span>
                          <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-0.5">
                            <span className="flex min-w-0 flex-wrap items-center gap-1">
                              {revision.modules.slice(0, 3).map((module) => <span key={module} className="inline-flex max-w-[150px] items-center gap-1 truncate rounded-md border border-[#E5E3EE] bg-white px-1.5 py-0.5 font-rt-mono text-[10px] leading-4 text-[#14131F]"><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#908FA1]" />{module}</span>)}
                              {!revision.modules.length ? <span className="text-[10px] text-[#77768B]">{revision.changeCounts.total ? `${revision.changeCounts.total} graph changes` : revision.indexingStatus.toLowerCase()}</span> : null}
                            </span>
                            <span className="font-rt-mono text-[10px] leading-4 text-[#5D5C70]">{revision.authorName ?? "Author unavailable"} · {relativeTime(revision.committedAt ?? revision.createdAt)} · {revision.changeCounts.total} changes</span>
                          </span>
                        </button>
                      </li>)}
                    </ol>
                  </div>)}
                </div>
              ) : <EmptyState icon={<Search aria-hidden="true" className="h-5 w-5" />} title="No revisions in this filter" detail="Try a wider time range or clear the module filter." />}
            </div>

            <footer className="flex shrink-0 items-center justify-center gap-1 border-t border-[#E5E3EE] px-4 py-2 text-xs text-[#5D5C70]">
              <span>Showing {revisions.length} of {pagination?.totalCount ?? revisions.length} revisions</span>
              {pagination?.hasNextPage ? <><span>·</span><button type="button" onClick={() => void loadOlder()} disabled={listLoading} className="font-medium text-[#2A2FC9] hover:underline disabled:no-underline">{listLoading ? "Loading…" : "Load older"}</button></> : null}
            </footer>
          </section>

          <section aria-labelledby="revision-inspector-title" className="flex min-h-[520px] flex-col overflow-hidden rounded-xl border border-[#E5E3EE] bg-white lg:col-span-6 lg:min-h-0">
            {detail ? <>
              <header className="shrink-0 border-b border-[#E5E3EE] bg-white px-3 py-2 sm:px-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 font-rt-mono text-[10px] text-[#5D5C70]">
                    <span className="rounded-md border border-[#C7CBF7] bg-[#EEF0FF] px-1.5 py-0.5 text-[#2A2FC9]">{shortSha(detail.revision.commitSha)}</span>
                    <span className="truncate">{detail.revision.authorName ?? "Author unavailable"}</span><span aria-hidden="true">·</span><span className="shrink-0">{relativeTime(detail.revision.committedAt)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {commitHref ? <a href={commitHref} target="_blank" rel="noreferrer" className={baseButton}><GitCommitHorizontal aria-hidden="true" className="h-3.5 w-3.5" />Open diff</a> : null}
                    <Link href={architectureHref} className={`${baseButton} hidden sm:inline-flex`}><GitFork aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />View architecture</Link>
                    <Link href={investigationHref} className="inline-flex items-center gap-1 rounded-xl bg-[#2A2FC9] px-2.5 py-1.5 text-xs font-medium text-white transition-colors duration-150 hover:bg-[#2226CA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />Investigate this change</Link>
                  </div>
                </div>
                <h2 id="revision-inspector-title" className="mt-2 font-headline text-lg font-semibold leading-6 tracking-[-0.25px] text-[#14131F]">{currentRevision ? revisionTitle(currentRevision) : detail.revision.message?.split(/\r?\n/)[0]?.trim() || "Commit message unavailable"}</h2>
              </header>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3 sm:px-4 sm:py-4">
                {loadMessage ? <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">{loadMessage}</div> : null}
                <section className="space-y-1.5">
                  <h3 className={eyebrow}>Commit summary</h3>
                  <p className="text-xs leading-[18px] text-[#14131F]">{detail.revision.message?.split(/\r?\n/).slice(1).join(" ").trim() || "No commit description was recorded. The details below summarize indexed graph changes for this revision."}</p>
                </section>

                <section className="space-y-1.5 border-t border-[#E5E3EE] pt-2">
                  <div className="flex items-center justify-between gap-2"><h3 className={eyebrow}>Investigation impact · {detail.investigations.length} related</h3><span className={mono}>saved citations</span></div>
                  {detail.investigations.length ? <div className="overflow-hidden rounded-xl border border-[#E5E3EE]">
                    {detail.investigations.map((investigation, index) => {
                      const changed = investigation.citations.some((citation) => citation.changed);
                      const firstCitation = investigation.citations[0];
                      return <Link key={investigation.id} href={`/dashboard/investigations/${encodeURIComponent(investigation.id)}`} className={`flex items-start justify-between gap-2 px-2.5 py-2 transition-colors hover:bg-[#FAF9FD] ${index ? "border-t border-[#E5E3EE]" : ""}`}>
                        <span className="min-w-0"><span className="block text-sm font-medium leading-5 text-[#14131F]">{investigation.title}</span><span className="mt-0.5 block truncate font-rt-mono text-[10px] leading-4 text-[#5D5C70]">{firstCitation ? `${firstCitation.filePath} · L${firstCitation.startLine}–${firstCitation.endLine}` : "Cited file overlaps this graph change"}</span></span>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${changed ? "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]" : "border-[#DCD9EA] bg-[#F4F3FA] text-[#454555]"}`}>{changed ? "Evidence changed" : "Related path"}</span>
                      </Link>;
                    })}
                  </div> : <p className="rounded-lg border border-dashed border-[#E5E3EE] px-3 py-2 text-xs text-[#5D5C70]">No saved investigation citations overlap the changed source paths in this revision.</p>}
                  {detail.investigations.length ? <p className="text-xs leading-[18px] text-[#5D5C70]">A matching changed path identifies related evidence; rerun the investigation to verify whether its conclusion still holds.</p> : null}
                </section>

                <section id="evolution-relevant-diff" className="scroll-mt-4 space-y-1.5 border-t border-[#E5E3EE] pt-2">
                  <div className="flex items-center justify-between gap-2"><h3 className={eyebrow}>Relevant graph diff</h3><span className={`${mono} max-w-[55%] truncate`}>{detail.changes.length} of {detail.totalGraphChanges} changes</span></div>
                  {detail.changes.length ? <div className="overflow-hidden rounded-xl border border-[#E5E3EE] bg-[#FAF9FD]">
                    <div className="max-h-52 overflow-auto py-1 font-rt-mono text-[10px] leading-[17px]">
                      {detail.changes.slice(0, 32).map((change) => <GraphDiffRows key={change.id} change={change} />)}
                      {detail.totalGraphChanges > detail.changes.length ? <p className="px-3 py-2 text-[#5D5C70]">Additional graph changes are omitted from this preview.</p> : null}
                    </div>
                  </div> : <p className="rounded-lg border border-dashed border-[#E5E3EE] px-3 py-2 text-xs text-[#5D5C70]">No graph-level changes were stored for this revision.</p>}
                  <p className="text-[10px] leading-4 text-[#77768B]">This view compares indexed graph records. It does not contain source-code patch lines.</p>
                </section>

                <section className="space-y-2 border-t border-[#E5E3EE] pt-2">
                  <div className="flex items-center justify-between gap-2"><h3 className={eyebrow}>Changed source paths</h3><span className={mono}>{detail.files.length} paths · {detail.totalGraphChanges} graph changes</span></div>
                  {detail.files.length ? <div className="overflow-hidden rounded-xl border border-[#E5E3EE]">
                    {detail.files.map((file, index) => <div key={file.path} className={`flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 ${index ? "border-t border-[#E5E3EE]" : ""}`}>
                      <span className="flex min-w-0 items-center gap-2"><span className="rounded-md border border-[#DCD9EA] bg-[#F4F3FA] px-1.5 py-0.5 font-rt-mono text-[10px] text-[#454555]">Δ</span><span className="truncate font-rt-mono text-[10px] text-[#14131F]">{file.path}</span></span>
                      <span className={`${mono} shrink-0`}>nodes +{file.addedNodes} ~{file.modifiedNodes} −{file.deletedNodes}</span>
                    </div>)}
                  </div> : <p className="rounded-lg border border-dashed border-[#E5E3EE] px-3 py-2 text-xs text-[#5D5C70]">No changed source paths were recorded.</p>}

                  <div className="space-y-1 pt-0.5">
                    <h4 className={eyebrow}>Symbols</h4>
                    <div className="flex flex-wrap gap-1">{detail.symbols.length ? detail.symbols.map((symbol) => <span key={symbol} className="rounded-md border border-[#E5E3EE] bg-white px-2 py-0.5 font-rt-mono text-[10px] text-[#14131F]">{symbol}</span>) : <span className="text-xs text-[#5D5C70]">No symbol changes recorded.</span>}</div>
                  </div>
                </section>

                <section className="grid gap-4 border-t border-[#E5E3EE] pt-2 sm:grid-cols-2">
                  <div className="space-y-1"><h3 className={eyebrow}>Affected modules</h3><div className="flex flex-wrap gap-1">{detail.modules.length ? detail.modules.map((module) => <span key={module} className="inline-flex items-center gap-1 rounded-md border border-[#E5E3EE] bg-white px-2 py-0.5 font-rt-mono text-[10px] text-[#14131F]"><span className="h-1.5 w-1.5 rounded-full bg-[#908FA1]" />{module}</span>) : <span className="text-xs text-[#5D5C70]">No module records in this diff.</span>}</div></div>
                  <div className="space-y-1"><h3 className={eyebrow}>Dependencies</h3>{detail.dependencies.length ? <ul className="space-y-1">{detail.dependencies.map((dependency) => <li key={dependency} className="font-rt-mono text-[10px] leading-4 text-[#5D5C70]">{dependency}</li>)}</ul> : <p className="font-rt-mono text-[10px] text-[#5D5C70]">No dependency changes recorded.</p>}</div>
                </section>
              </div>
            </> : detailLoading ? <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center"><span className="h-7 w-7 animate-spin rounded-full border-2 border-[#C7CBF7] border-t-[#2A2FC9]" /><p className="text-sm text-[#5D5C70]">Loading revision evidence…</p></div> : <EmptyState icon={<FileCode2 aria-hidden="true" className="h-5 w-5" />} title={selectedRepository ? "Select a revision" : "Repository evolution"} detail={selectedRepository ? "Choose a commit from the timeline to inspect its indexed graph changes and related investigations." : "Choose a readable repository to explore its indexed commit history."} />}
          </section>
        </main>
      </div>

      {jumpOpen ? <JumpDialog query={jumpQuery} onQuery={setJumpQuery} results={jumpResults} onClose={() => { setJumpOpen(false); setJumpQuery(""); }} onSelect={goToRevision} /> : null}
      {compareOpen ? <CompareDialog revisions={revisions} baseId={compareBaseId} headId={compareHeadId} href={compareHref} onBase={setCompareBaseId} onHead={setCompareHeadId} onClose={() => setCompareOpen(false)} /> : null}
    </div>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return <span className="inline-flex items-baseline gap-1"><span className="font-rt-mono text-[11px] font-medium tabular-nums text-[#14131F]">{value}</span><span>{label}</span></span>;
}

function EmptyState({ icon, title, detail }: { icon: ReactNode; title: string; detail: string }) {
  return <div className="flex min-h-[260px] flex-1 flex-col items-center justify-center px-6 py-12 text-center"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F4F3FA] text-[#73728A]">{icon}</span><h2 className="mt-3 font-headline text-base font-semibold text-[#14131F]">{title}</h2><p className="mt-1 max-w-sm text-xs leading-[18px] text-[#5D5C70]">{detail}</p></div>;
}

function GraphDiffRows({ change }: { change: EvolutionGraphChange }) {
  const before = change.beforeState;
  const after = change.afterState;
  if (change.entityType === "EDGE") {
    const state = after ?? before;
    if (!state) return <p className="px-3 py-0.5 text-[#5D5C70]">· {change.entityKey}</p>;
    const source = state.source?.split("::").at(-1) ?? state.source ?? "Unknown source";
    const target = state.target?.split("::").at(-1) ?? state.target ?? "Unknown target";
    const text = `${source} → ${target}${state.edgeType ? ` (${state.edgeType.toLowerCase()})` : ""}`;
    return <p className={`px-3 py-0.5 ${change.changeType === "ADDED" ? "border-l-2 border-[#059669] bg-[#ECFDF5] text-[#065F46]" : change.changeType === "DELETED" ? "border-l-2 border-[#DC2626] bg-[#FEF2F2] text-[#991B1B]" : "text-[#454555]"}`}><span className="mr-2">{change.changeType === "ADDED" ? "+" : change.changeType === "DELETED" ? "−" : "~"}</span>{text}</p>;
  }
  return <>
    {before ? <p className={`px-3 py-0.5 ${change.changeType === "DELETED" ? "border-l-2 border-[#DC2626] bg-[#FEF2F2] text-[#991B1B]" : "text-[#5D5C70]"}`}><span className="mr-2">−</span>{stateDescription(before, change.entityKey)}</p> : null}
    {after ? <p className={`px-3 py-0.5 ${change.changeType === "ADDED" || change.changeType === "MODIFIED" ? "border-l-2 border-[#059669] bg-[#ECFDF5] text-[#065F46]" : "text-[#5D5C70]"}`}><span className="mr-2">+</span>{stateDescription(after, change.entityKey)}</p> : null}
  </>;
}

function JumpDialog({ query, onQuery, results, onClose, onSelect }: {
  query: string;
  onQuery: (query: string) => void;
  results: readonly RepositoryRevisionListItem[];
  onClose: () => void;
  onSelect: (revision: RepositoryRevisionListItem) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  return <div className="fixed inset-0 z-[100] flex items-start justify-center bg-[#1B1B24]/40 px-4 pt-[8vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-labelledby="evolution-jump-title" className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#C6C5D8] bg-white shadow-[0_24px_64px_-16px_rgba(18,19,27,0.22)]">
      <h2 id="evolution-jump-title" className="sr-only">Jump to a commit</h2>
      <div className="flex items-center gap-2 border-b border-[#E5E3EE] px-4 py-3"><Search aria-hidden="true" className="h-4 w-4 text-[#5D5C70]" /><input autoFocus value={query} onChange={(event) => { onQuery(event.target.value); setActiveIndex(0); }} onKeyDown={(event) => { if (event.key === "Escape") onClose(); if (event.key === "ArrowDown" && results.length) { event.preventDefault(); setActiveIndex((index) => (index + 1) % results.length); } if (event.key === "ArrowUp" && results.length) { event.preventDefault(); setActiveIndex((index) => (index - 1 + results.length) % results.length); } if (event.key === "Enter" && results[activeIndex]) { event.preventDefault(); onSelect(results[activeIndex]!); } }} placeholder="Jump to a commit, branch, or author…" className="min-w-0 flex-1 bg-transparent text-sm text-[#14131F] outline-none placeholder:text-[#88879A]" /><button type="button" onClick={onClose} className="rounded-md bg-[#EFECF9] px-1.5 py-1 font-rt-mono text-[10px] text-[#5D5C70]">ESC</button></div>
      <div className="max-h-[55vh] overflow-y-auto p-2">{results.length ? <ul className="space-y-1">{results.map((revision, index) => <li key={revision.id}><button type="button" onMouseEnter={() => setActiveIndex(index)} onClick={() => onSelect(revision)} className={`flex w-full items-start justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${index === activeIndex ? "bg-[#F2F1FF]" : "hover:bg-[#FAF9FD]"}`}><span className="min-w-0"><span className="block truncate text-sm font-medium text-[#14131F]">{revisionTitle(revision)}</span><span className="mt-1 block truncate font-rt-mono text-[10px] text-[#5D5C70]">{revision.authorName ?? "Author unavailable"} · {revision.branch ?? "branch unavailable"}</span></span><span className="shrink-0 font-rt-mono text-[10px] text-[#2A2FC9]">{shortSha(revision.commitSha)}</span></button></li>)}</ul> : <p className="px-4 py-10 text-center text-sm text-[#5D5C70]">No matching commits in loaded history.</p>}</div>
      <div className="flex items-center justify-between border-t border-[#E5E3EE] px-4 py-2 text-[10px] text-[#77768B]"><span>Use ↑ ↓ to navigate · Enter to open</span><span className="inline-flex items-center gap-1"><Command aria-hidden="true" className="h-3 w-3" />K</span></div>
    </section>
  </div>;
}

function CompareDialog({ revisions, baseId, headId, href, onBase, onHead, onClose }: {
  revisions: readonly RepositoryRevisionListItem[];
  baseId: string;
  headId: string;
  href: string | null;
  onBase: (id: string) => void;
  onHead: (id: string) => void;
  onClose: () => void;
}) {
  return <div className="fixed inset-0 z-[100] flex items-start justify-center bg-[#1B1B24]/40 px-4 pt-[10vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-labelledby="compare-revisions-title" className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#C6C5D8] bg-white shadow-[0_24px_64px_-16px_rgba(18,19,27,0.22)]">
      <div className="flex items-center justify-between border-b border-[#E5E3EE] px-4 py-3"><div><h2 id="compare-revisions-title" className="font-headline text-base font-semibold text-[#14131F]">Compare revisions</h2><p className="mt-0.5 text-xs text-[#5D5C70]">Choose two indexed commits to compare on GitHub.</p></div><button type="button" aria-label="Close comparison dialog" onClick={onClose} className="rounded-lg p-1.5 text-[#5D5C70] hover:bg-[#F4F3FA]"><X aria-hidden="true" className="h-4 w-4" /></button></div>
      <div className="space-y-4 p-4"><label className="block space-y-1.5"><span className={eyebrow}>Base revision</span><select value={baseId} onChange={(event) => onBase(event.target.value)} className="w-full rounded-xl border border-[#E5E3EE] bg-white px-3 py-2 font-rt-mono text-xs text-[#14131F] outline-none focus:ring-2 focus:ring-[#2A2FC9]">{revisions.map((revision) => <option key={revision.id} value={revision.id}>{shortSha(revision.commitSha)} · {revisionTitle(revision)}</option>)}</select></label><label className="block space-y-1.5"><span className={eyebrow}>Compare with</span><select value={headId} onChange={(event) => onHead(event.target.value)} className="w-full rounded-xl border border-[#E5E3EE] bg-white px-3 py-2 font-rt-mono text-xs text-[#14131F] outline-none focus:ring-2 focus:ring-[#2A2FC9]">{revisions.map((revision) => <option key={revision.id} value={revision.id}>{shortSha(revision.commitSha)} · {revisionTitle(revision)}</option>)}</select></label><div className="flex justify-end gap-2 border-t border-[#E5E3EE] pt-3"><button type="button" onClick={onClose} className={baseButton}>Cancel</button>{href && baseId !== headId ? <a href={href} target="_blank" rel="noreferrer" onClick={onClose} className="inline-flex items-center gap-1.5 rounded-xl bg-[#2A2FC9] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2226CA]">Open comparison <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" /></a> : <button type="button" disabled className="inline-flex items-center gap-1.5 rounded-xl bg-[#2A2FC9] px-3 py-1.5 text-xs font-medium text-white opacity-50">Choose two revisions</button>}</div></div>
    </section>
  </div>;
}
