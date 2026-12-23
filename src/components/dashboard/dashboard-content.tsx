"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Command,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import {
  type DashboardInvestigation,
  type DashboardRepository,
} from "@/components/dashboard/dashboard-data";

export function InvestigationComposer({
  repositories,
  selectedRepository,
  selectedBranch,
  question,
  message,
  isRunning,
  aiConfigured = true,
  aiEnabled = true,
  repositoryExcluded = false,
  focusSignal,
  architectureHref,
  onQuestionChange,
  onSelectRepository,
  onSelectBranch,
  onSubmit,
}: {
  repositories: readonly DashboardRepository[];
  selectedRepository: DashboardRepository;
  selectedBranch: string;
  question: string;
  message: string | null;
  isRunning: boolean;
  aiConfigured?: boolean;
  aiEnabled?: boolean;
  repositoryExcluded?: boolean;
  focusSignal: number;
  architectureHref: string;
  onQuestionChange: (question: string) => void;
  onSelectRepository: (repositoryId: string) => void;
  onSelectBranch: (branch: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (focusSignal > 0) textareaRef.current?.focus({ preventScroll: true });
  }, [focusSignal]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      formRef.current?.requestSubmit();
    }
  }

  return (
    <form
      id="investigation-composer"
      ref={formRef}
      onSubmit={onSubmit}
      className="overflow-hidden rounded-2xl border border-[#c9c7ff] bg-white shadow-[0_2px_8px_rgba(48,41,201,0.08)] transition-[box-shadow,border-color] duration-200 focus-within:border-[#a9a6ff] focus-within:shadow-[0_0_0_4px_rgba(55,48,213,0.10),0_8px_24px_-14px_rgba(48,41,201,0.18)]"
    >
      <div className="flex min-h-[84px] items-start gap-3 px-5 py-5 sm:px-6">
        <Sparkles aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-[#3029c9]" />
        <textarea
          ref={textareaRef}
          value={question}
          disabled={!aiEnabled || repositoryExcluded}
          onChange={(event) => onQuestionChange(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          placeholder="Ask anything about your codebase..."
          aria-label="Ask anything about your codebase"
            className="min-h-10 min-w-0 flex-1 resize-y bg-transparent text-base leading-6 text-[#1b1b24] outline-none placeholder:text-[#85849a] disabled:cursor-not-allowed disabled:opacity-60 sm:text-[17px]"
        />
      </div>
      <div className="flex flex-col gap-3 border-t border-[#e8e7f0] bg-[#fcfbfe] px-4 py-3 sm:flex-row sm:items-center sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="relative inline-flex min-w-0 items-center gap-1.5 rounded-full border border-[#e2e1ed] bg-white py-1.5 pl-2.5 pr-8 text-xs text-[#3d3d50] shadow-[0_1px_2px_rgba(30,30,45,0.03)]">
            <GitFork aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#3029c9]" />
            <span className="sr-only">Repository</span>
            <select value={selectedRepository.id} onChange={(event) => onSelectRepository(event.target.value)} className="max-w-[190px] min-w-0 appearance-none truncate bg-transparent pr-1 font-medium text-[#262633] outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] sm:max-w-[230px]">
              {repositories.map((repository) => <option key={repository.id} value={repository.id}>{repository.fullName}</option>)}
            </select>
            <span aria-hidden="true" className="text-[#a4a3b3]">·</span>
            <span className="sr-only">Branch</span>
            <select value={selectedBranch} onChange={(event) => onSelectBranch(event.target.value)} className="max-w-[92px] appearance-none truncate bg-transparent font-rt-mono text-[11px] text-[#6a697e] outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5]">
              {selectedRepository.branches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-[#77768c]" />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 sm:ml-auto sm:gap-3">
          <span className="hidden items-center gap-1 text-xs text-[#79788d] md:inline-flex"><Command aria-hidden="true" className="h-3.5 w-3.5" /><span>↵ to run</span></span>
          <Link href={architectureHref} className="inline-flex min-h-9 items-center justify-center rounded-full border border-[#e0dfeb] bg-white px-4 text-sm font-medium text-[#292938] transition-colors duration-150 hover:border-[#c8c6dc] hover:bg-[#f8f7fc] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5]">Open architecture</Link>
          <button type="submit" disabled={isRunning || !aiConfigured || !aiEnabled || repositoryExcluded} title={!aiEnabled ? "AI Investigations are turned off for this workspace" : repositoryExcluded ? "This repository is excluded from AI Investigations" : undefined} className="inline-flex min-h-9 items-center justify-center gap-2 rounded-full bg-[#3029d1] px-5 text-sm font-medium text-white shadow-[0_2px_4px_rgba(48,41,209,0.16)] transition-[background-color,transform,box-shadow] duration-150 hover:bg-[#2520b9] hover:shadow-[0_5px_12px_-5px_rgba(48,41,209,0.48)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-70">
            {isRunning ? <><RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />Investigating</> : !aiEnabled ? "AI paused" : repositoryExcluded ? "Repository excluded" : !aiConfigured ? "AI not configured" : <>Investigate <ArrowRight aria-hidden="true" className="h-4 w-4" /> </>}
          </button>
        </div>
      </div>
      {message ? <p role="status" className="border-t border-[#e7e6f0] bg-[#f8f7ff] px-5 py-2.5 text-xs leading-5 text-[#4d4c68] sm:px-6">{message}</p> : null}
    </form>
  );
}

function RepositoryStatus({ repository }: { repository: DashboardRepository }) {
  if (repository.status === "ready") {
    return <span className="inline-flex items-center gap-1.5 rounded-full border border-[#a8f0d0] bg-[#effcf6] px-3 py-1.5 text-xs font-medium text-[#087858]"><CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />Ready</span>;
  }
  if (repository.status === "indexing") {
    const hasProgress = typeof repository.progress === "number" && Number.isFinite(repository.progress);
    return <span className="inline-flex items-center gap-1.5 rounded-full border border-[#c9c8ff] bg-[#f2f1ff] px-3 py-1.5 text-xs font-medium text-[#3029c9]" aria-label={hasProgress ? `Indexing ${repository.progress}%` : "Indexing. Completion percentage is not recorded."}><RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />{hasProgress ? `Indexing ${repository.progress}%` : "Indexing"}</span>;
  }
  if (repository.status === "failed") {
    return <span className="inline-flex items-center gap-1.5 rounded-full border border-[#ffc1c1] bg-[#fff1f1] px-3 py-1.5 text-xs font-medium text-[#9f3030]"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />Index failed</span>;
  }
  if (repository.status === "pending") {
    return <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e2e1ed] bg-[#f8f7fb] px-3 py-1.5 text-xs font-medium text-[#646377]"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />Not indexed</span>;
  }
  return <span className="inline-flex items-center gap-1.5 rounded-full border border-[#ffdf84] bg-[#fff9e9] px-3 py-1.5 text-xs font-medium text-[#a64a00]"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />Out of date</span>;
}

function RepositoryRow({
  repository,
  selected,
  onSelect,
  onUseInComposer,
}: {
  repository: DashboardRepository;
  selected: boolean;
  onSelect: () => void;
  onUseInComposer: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  async function copyRepositoryName() {
    try {
      await navigator.clipboard.writeText(repository.fullName);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <article className={`group relative flex min-h-[99px] items-center border-b border-[#e7e6ef] px-4 transition-colors duration-150 last:border-b-0 sm:px-5 ${selected ? "bg-[#f7f6ff]" : "bg-white hover:bg-[#fbfaff]"}`}>
      <button type="button" aria-pressed={selected} onClick={onSelect} className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 pr-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3730d5] sm:grid-cols-[minmax(0,1fr)_auto_72px] sm:gap-x-4 sm:pr-4">
        <span className="min-w-0">
          <span className="block truncate text-[11px] leading-4 text-[#67677e]">{repository.owner} <span className="px-0.5 text-[#a4a3b2]">/</span> <span className={`text-[17px] font-semibold tracking-[-0.02em] ${selected ? "text-[#3029c9]" : "text-[#191925]"}`}>{repository.name}</span></span>
          <span className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#65657d]">
            <span className="inline-flex items-center gap-1"><GitBranch aria-hidden="true" className="h-3.5 w-3.5" /><span className="font-rt-mono">{repository.branch}</span></span>
            <span className="inline-flex items-center gap-1.5"><GitCommitHorizontal aria-hidden="true" className="h-3.5 w-3.5" /><span className="font-rt-mono">{repository.commit?.slice(0, 7) ?? "not indexed"}</span></span>
            <span className="inline-flex items-center gap-1"><FileText aria-hidden="true" className="h-3.5 w-3.5" />{repository.files === null ? "File count unavailable" : `${repository.files.toLocaleString()} files`}</span>
          </span>
        </span>
        <span className="justify-self-start sm:justify-self-end"><RepositoryStatus repository={repository} /></span>
        <span className="hidden text-right text-xs text-[#67677e] sm:block">{repository.lastActivity}</span>
      </button>
      <span className="hidden shrink-0 text-right text-[11px] text-[#67677e] max-sm:block">{repository.lastActivity}</span>
      <div className="relative ml-1 shrink-0">
        <button type="button" aria-label={`Actions for ${repository.fullName}`} aria-expanded={menuOpen} onClick={() => setMenuOpen((current) => !current)} className={`flex h-8 w-8 items-center justify-center rounded-lg text-[#77768c] transition-colors hover:bg-[#eeedf6] hover:text-[#2d2d3a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 ${menuOpen ? "sm:opacity-100" : ""}`}>
          <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
        </button>
        {menuOpen ? <div className="absolute right-0 top-full z-30 mt-1 w-48 rounded-xl border border-[#e1e0eb] bg-white p-1.5 shadow-[0_16px_42px_-18px_rgba(29,29,52,0.28)]">
          <button type="button" onClick={() => { onUseInComposer(); setMenuOpen(false); }} className="w-full rounded-lg px-3 py-2 text-left text-xs text-[#3c3b4b] hover:bg-[#f5f4fa]">Use in investigation</button>
          <Link href="/workspaces" onClick={() => setMenuOpen(false)} className="block rounded-lg px-3 py-2 text-xs text-[#3c3b4b] hover:bg-[#f5f4fa]">Open repositories</Link>
          <button type="button" onClick={() => void copyRepositoryName()} className="w-full rounded-lg px-3 py-2 text-left text-xs text-[#3c3b4b] hover:bg-[#f5f4fa]">Copy repository name</button>
          {copyState !== "idle" ? <p role="status" className="px-3 pb-1 pt-1 text-[10px] text-[#73738a]">{copyState === "copied" ? "Copied to clipboard." : "Clipboard access unavailable."}</p> : null}
        </div> : null}
      </div>
    </article>
  );
}

export function RepositoryList({
  repositories,
  selectedRepositoryId,
  architectureHref,
  onSelectRepository,
  onUseInComposer,
}: {
  repositories: readonly DashboardRepository[];
  selectedRepositoryId: string;
  architectureHref: string;
  onSelectRepository: (repository: DashboardRepository) => void;
  onUseInComposer: (repository: DashboardRepository) => void;
}) {
  return (
    <section id="repositories" className="mt-9 scroll-mt-24">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h2 className="font-headline text-[22px] font-semibold tracking-[-0.025em] text-[#191925]">Your repositories</h2>
          <span className="font-rt-mono text-xs text-[#67677e]">{repositories.length}</span>
          <span className="text-xs text-[#77768c]">accessible repositories</span>
        </div>
        <Link href="/workspaces" className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#e0dfeb] bg-white px-4 text-xs font-medium text-[#292938] transition-colors hover:border-[#c8c6dc] hover:bg-[#faf9fd] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5]"><Plus aria-hidden="true" className="h-3.5 w-3.5" />Add repository</Link>
      </div>
      <div className="overflow-visible rounded-2xl border border-[#e1e0ed] bg-white shadow-[0_2px_5px_rgba(27,27,36,0.035)]">
        {repositories.length ? repositories.map((repository) => <RepositoryRow key={repository.id} repository={repository} selected={selectedRepositoryId === repository.id} onSelect={() => onSelectRepository(repository)} onUseInComposer={() => onUseInComposer(repository)} />) : <div className="px-6 py-14 text-center"><GitFork aria-hidden="true" className="mx-auto h-6 w-6 text-[#85849a]" /><p className="mt-3 text-sm font-medium text-[#262633]">No repositories connected</p><p className="mt-1 text-xs text-[#77778c]">Connect a GitHub repository from your workspace to get started.</p><Link href="/workspaces" className="mt-4 inline-flex rounded-full bg-[#3029d1] px-4 py-2 text-xs font-medium text-white">Open workspaces</Link></div>}
      </div>
      <Link href={architectureHref} className="sr-only">Open the selected repository architecture</Link>
    </section>
  );
}

export function RecentInvestigations({
  investigations,
  selectedInvestigationId,
  onSelect,
}: {
  investigations: readonly DashboardInvestigation[];
  selectedInvestigationId: string | null;
  onSelect: (investigation: DashboardInvestigation) => void;
}) {
  return (
    <section className="mt-9" aria-labelledby="recent-investigations-heading">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="recent-investigations-heading" className="font-headline text-[22px] font-semibold tracking-[-0.025em] text-[#191925]">Recent investigations</h2>
        <Link href="/dashboard/investigations" className="rounded-md px-2 py-1 text-xs font-medium text-[#3029c9] transition-colors hover:bg-[#f0efff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5]">View all</Link>
      </div>
      <div className="overflow-hidden rounded-2xl border border-[#e1e0ed] bg-white shadow-[0_2px_5px_rgba(27,27,36,0.035)]">
        {investigations.length ? investigations.map((investigation) => (
          <button key={investigation.id} type="button" onClick={() => onSelect(investigation)} className={`flex min-h-[98px] w-full flex-col justify-center gap-2 border-b border-[#e7e6ef] px-4 py-4 text-left transition-colors last:border-b-0 hover:bg-[#fbfaff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3730d5] sm:flex-row sm:items-center sm:justify-between sm:px-5 ${selectedInvestigationId === investigation.id ? "bg-[#f7f6ff]" : ""}`}>
            <span className="min-w-0">
              <span className="block truncate text-[16px] font-semibold tracking-[-0.015em] text-[#191925]">{investigation.question}</span>
              <span className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#67677e]">
                <span>{investigation.repository}</span>
                <span className="font-rt-mono">{investigation.commit}</span>
                <span className="inline-flex items-center gap-1"><FileText aria-hidden="true" className="h-3.5 w-3.5" />{investigation.evidenceCount} evidence sources</span>
              </span>
            </span>
            <span className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
              {investigation.evidenceChanged ? <span className="inline-flex items-center gap-1.5 rounded-full border border-[#ffdf84] bg-[#fff9e9] px-2.5 py-1 text-xs font-medium text-[#a64a00]"><RefreshCw aria-hidden="true" className="h-3 w-3" />Evidence changed</span> : null}
              <span className="text-xs text-[#67677e]">{investigation.lastActivity}</span>
            </span>
          </button>
        )) : <p className="px-5 py-8 text-sm text-[#77768c]">No investigations have been run for this workspace.</p>}
      </div>
    </section>
  );
}

function InfoCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-[#e1e0ed] bg-white p-5 shadow-[0_2px_5px_rgba(27,27,36,0.035)] sm:p-5 ${className}`}>{children}</section>;
}

export function DashboardInsights({
  repositories,
  changedInvestigations,
  onRunAgain,
  rerunState,
}: {
  repositories: readonly DashboardRepository[];
  changedInvestigations: readonly DashboardInvestigation[];
  onRunAgain: (investigationId: string) => void;
  rerunState: "idle" | "opening" | "opened";
}) {
  const indexing = repositories.filter((repository) => repository.status === "indexing");
  const ready = repositories.filter((repository) => repository.status === "ready").length;
  const outOfDate = repositories.filter((repository) => repository.status === "out-of-date").length;
  const failed = repositories.filter((repository) => repository.status === "failed").length;
  const pending = repositories.filter((repository) => repository.status === "pending").length;
  const latestChanged = changedInvestigations[0];

  return (
    <aside id="recent-changes" className="scroll-mt-24 space-y-7" aria-label="Workspace status">
      <InfoCard>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.1em] text-[#626278]">Indexing status</h2>
          <span className="text-sm font-medium text-[#3029c9]">{indexing.length} active</span>
        </div>
        {indexing.length ? <ul className="mt-4 space-y-2">{indexing.map((repository) => <li key={repository.id} className="flex items-center justify-between gap-3 text-xs"><span className="truncate font-medium text-[#262633]">{repository.fullName}</span><span className="shrink-0 text-[#69697f]">Indexing</span></li>)}</ul> : <p className="mt-4 text-xs text-[#6a697f]">No repository indexing is active.</p>}
        <p className="mt-5 border-t border-[#e7e6ef] pt-3 text-xs text-[#66657c]">{ready} ready <span className="px-1">·</span> {indexing.length} indexing <span className="px-1">·</span> {outOfDate} out of date{failed ? ` · ${failed} failed` : ""}{pending ? ` · ${pending} not indexed` : ""}</p>
      </InfoCard>

      <InfoCard>
        <h2 className="text-xs font-semibold uppercase tracking-[0.1em] text-[#626278]">Repository activity</h2>
        {repositories.length ? <ul className="mt-3 divide-y divide-[#e7e6ef]">{repositories.slice(0, 3).map((repository) => <li key={repository.id} className="py-3 first:pt-2 last:pb-0"><div className="flex items-center justify-between gap-3"><p className="truncate text-xs font-medium text-[#232330]">{repository.fullName}</p><span className="shrink-0 text-xs text-[#77768c]">{repository.lastActivity}</span></div><p className="mt-2 break-words text-xs leading-5 text-[#65657c]">{repository.status === "ready" ? "Index ready" : repository.status === "indexing" ? "Indexing in progress" : repository.status === "failed" ? "Index failed" : repository.status === "pending" ? "Not indexed" : "Index may be out of date"}</p></li>)}</ul> : <p className="mt-3 text-xs text-[#6a697f]">Repository activity will appear here after a repository is connected.</p>}
      </InfoCard>

      <InfoCard>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.1em] text-[#626278]">Evidence status</h2>
          {latestChanged ? <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#ffdf84] bg-[#fff9e9] px-2.5 py-1 text-xs font-medium text-[#a64a00]"><RefreshCw aria-hidden="true" className="h-3 w-3" />Evidence changed</span> : <span className="text-xs text-[#087858]">Current</span>}
        </div>
        {latestChanged ? <><p className="mt-5 text-sm font-medium leading-5 text-[#20202d]">{latestChanged.question}</p><p className="mt-1 text-sm leading-6 text-[#65657c]">Cited source evidence changed in {latestChanged.repository}.</p>{latestChanged.workspaceId && latestChanged.repositoryId && latestChanged.commitSha ? <Link href={`/dashboard/evolution?workspace=${encodeURIComponent(latestChanged.workspaceId)}&repo=${encodeURIComponent(latestChanged.repositoryId)}&commit=${encodeURIComponent(latestChanged.commitSha)}`} className="mt-3 inline-flex text-xs font-medium text-[#3029c9] hover:text-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5]">View this change in Evolution</Link> : null}<button type="button" onClick={() => onRunAgain(latestChanged.id)} disabled={rerunState === "opening"} className="mt-4 flex h-8 w-full items-center justify-center gap-1.5 rounded-full border border-[#e3e2ed] bg-[#f8f7fb] text-xs font-medium text-[#292938] transition-colors hover:border-[#c9c7dc] hover:bg-[#f1f0f8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] disabled:cursor-wait disabled:opacity-70">
          {rerunState === "opening" ? <><RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />Starting investigation</> : rerunState === "opened" ? <><Check aria-hidden="true" className="h-3.5 w-3.5 text-[#09815f]" />Investigation opened</> : <><RefreshCw aria-hidden="true" className="h-3 w-3" />Run again</>}
        </button></> : <p className="mt-5 text-sm leading-6 text-[#65657c]">No saved investigation has changed cited evidence.</p>}
      </InfoCard>
    </aside>
  );
}

export function DashboardContextNotice({ changedCount }: { changedCount: number }) {
  return (
    <h1 className="mb-12 font-headline text-[21px] font-semibold tracking-[-0.02em] text-[#1e1e2b] sm:text-[23px]">{changedCount ? `Cited source changed for ${changedCount} ${changedCount === 1 ? "investigation" : "investigations"}.` : "Understand your repositories with evidence-backed investigations."}</h1>
  );
}

