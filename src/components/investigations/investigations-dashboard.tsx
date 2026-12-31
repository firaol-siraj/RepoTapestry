"use client";

import { aiProviderStatusMessage, type AiProviderStatus } from "@/lib/ai/status";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowUpRight,
  Blocks,
  CheckCircle2,
  Code2,
  Command,
  Copy,
  Database,
  FolderGit2,
  GitBranch,
  History,
  Menu,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import {
  DashboardProfileMenu,
  DashboardSearchDialog,
  type DashboardSearchRepository,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
  type DashboardWorkspaceLink,
} from "@/components/dashboard/dashboard-sidebar";
import {
  acceptInvestigationUpdate,
  buildPendingInvestigationReport,
  isInvestigationRunning,
  resolveReportSelection,
  shouldSyncInvestigationUrl,
  upsertInvestigationHistory,
} from "@/lib/investigations/client-state";
import {
  STITCH_INV_FIXTURE_HISTORY,
  STITCH_INV_FIXTURE_REPORT,
} from "@/lib/investigations/fixture";
import type {
  InvestigationCitationView,
  InvestigationHistoryItem,
  InvestigationReportView,
} from "@/lib/investigations/types";

function renderInlineCodeCopy(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code key={idx} className="font-rt-mono text-[0.92em] text-[#14131F]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function renderCodeTokens(text: string) {
  const parts = text.split(
    /(\/\/.*$|'[^']*'|"[^"]*"|`[^`]*`|\b(?:export|function|const|let|var|return|if|else|async|await|throw|new|import|from|type|interface)\b|\b[a-zA-Z_][a-zA-Z0-9_]*(?=\())/g,
  );
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("//")) {
      return (
        <span key={idx} className="code-cm">
          {part}
        </span>
      );
    }
    if (part.startsWith("'") || part.startsWith('"') || part.startsWith("`")) {
      return (
        <span key={idx} className="code-str">
          {part}
        </span>
      );
    }
    if (
      /^(export|function|const|let|var|return|if|else|async|await|throw|new|import|from|type|interface)$/.test(
        part,
      )
    ) {
      return (
        <span key={idx} className="code-kw">
          {part}
        </span>
      );
    }
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(part) && text.includes(`${part}(`)) {
      return (
        <span key={idx} className="code-fn">
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function relativeTime(value: string): string {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const mins = Math.floor(elapsed / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function InvestigationsDashboard({
  user,
  workspaces,
  workspaceName,
  workspaceId,
  repositories,
  fontClassName,
  useFixture = false,
  initialReport,
  initialHistory,
  initialCiteIndex,
  initialStepId,
  initialNewMode = false,
  aiStatus = "configured",
  aiEnabled = true,
  initialComposerPrompt = "",
  initialRepoFullName,
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  workspaceName: string;
  workspaceId?: string;
  repositories: readonly DashboardSearchRepository[];
  fontClassName: string;
  useFixture?: boolean;
  initialReport?: InvestigationReportView | null;
  initialHistory?: readonly InvestigationHistoryItem[];
  initialCiteIndex?: number;
  initialStepId?: string;
  initialNewMode?: boolean;
  aiStatus?: AiProviderStatus;
  aiEnabled?: boolean;
  initialComposerPrompt?: string;
  initialRepoFullName?: string;
}) {
  const aiConfigured = aiStatus === "configured" || aiStatus === "operational";
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);

  const [report, setReport] = useState<InvestigationReportView | null>(() =>
    useFixture ? STITCH_INV_FIXTURE_REPORT : (initialReport ?? null),
  );
  const [localHistory, setLocalHistory] = useState<InvestigationHistoryItem[]>([]);
  const history = useMemo(() => {
    const base = useFixture ? [...STITCH_INV_FIXTURE_HISTORY] : [...(initialHistory ?? [])];
    if (!localHistory.length) return base;
    const localIds = new Set(localHistory.map((item) => item.id));
    return [...localHistory, ...base.filter((item) => !localIds.has(item.id))];
  }, [initialHistory, localHistory, useFixture]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyRepoFilter, setHistoryRepoFilter] = useState("");

  const [newMode, setNewMode] = useState(initialNewMode && !report);
  const [selectedRepo, setSelectedRepo] = useState(
    initialRepoFullName ?? report?.repo ?? repositories[0]?.fullName ?? "acme/acme-platform",
  );
  const selectedRepositoryExcluded = repositories.some((repository) => repository.fullName.toLowerCase() === selectedRepo.toLowerCase() && repository.aiExcluded);
  const [question, setQuestion] = useState(initialComposerPrompt);
  const [scopeChip, setScopeChip] = useState<string | null>(null);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [activeCiteIndex, setActiveCiteIndex] = useState<number>(() => {
    if (initialCiteIndex && initialReport?.citations.some((citation) => citation.index === initialCiteIndex)) return initialCiteIndex;
    if (useFixture) return 3;
    return initialReport?.citations[0]?.index ?? 1;
  });
  const [activeStepId, setActiveStepId] = useState<string>(() => {
    if (initialStepId && initialReport?.steps.some((step) => step.id === initialStepId)) return initialStepId;
    if (useFixture) return "step_3";
    return initialReport?.steps[0]?.id ?? "";
  });
  const [hoveredCite, setHoveredCite] = useState<InvestigationCitationView | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const [mobileViewerOpen, setMobileViewerOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const codeContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(t);
  }, [toast]);

  // SSE reconnects automatically; a small polling fallback keeps status current
  // across server restarts and deployments with multiple workers.
  useEffect(() => {
    const reportId = report?.id;
    if (useFixture || !reportId) return;
    if (!isInvestigationRunning(report?.status)) return;

    const controller = new AbortController();
    const es = new EventSource(`/api/investigations/${encodeURIComponent(reportId)}/events`);
    let pollTimer: number | null = null;
    let stopped = false;

    const applyIncomingReport = (incoming: InvestigationReportView) => {
      const accepted = acceptInvestigationUpdate(reportId, incoming);
      if (!accepted || stopped) return;
      setReport(accepted);
      setLocalHistory((prev) => upsertInvestigationHistory(prev, accepted));
      setHoveredCite((prev) =>
        prev && accepted.citations.some((c) => c.index === prev.index) ? prev : null,
      );
      setActiveCiteIndex((prev) => resolveReportSelection(accepted, prev).activeCiteIndex);
      setActiveStepId((prev) => resolveReportSelection(accepted, undefined, prev).activeStepId);
      if (!isInvestigationRunning(accepted.status)) {
        stopped = true;
        es.close();
        if (pollTimer !== null) window.clearInterval(pollTimer);
      }
    };

    const refreshReport = async () => {
      try {
        const response = await fetch(`/api/investigations/${encodeURIComponent(reportId)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const payload = await response.json() as { investigation?: InvestigationReportView };
        if (!payload.investigation || stopped) return;
        applyIncomingReport(payload.investigation);
      } catch {
        // Ignore aborted fetches and transient network errors; SSE/polling will retry.
      }
    };
    es.onmessage = (evt) => {
      if (stopped) return;
      try {
        const data = JSON.parse(evt.data) as {
          type?: string;
          report?: InvestigationReportView;
        };
        if (data.report) {
          applyIncomingReport(data.report);
        } else if (data.type === "progress") {
          void refreshReport();
        }
        if (data.type === "complete" || data.type === "failed" || data.type === "cancelled") {
          if (!data.report) void refreshReport();
          es.close();
        }
      } catch {
        // ignore parse errors
      }
    };
    es.onerror = () => {
      if (stopped) return;
      if (pollTimer === null) {
        void refreshReport();
        pollTimer = window.setInterval(() => void refreshReport(), 2000);
      }
    };
    es.onopen = () => {
      if (pollTimer !== null) window.clearInterval(pollTimer);
      pollTimer = null;
    };
    return () => {
      stopped = true;
      controller.abort();
      es.close();
      if (pollTimer !== null) window.clearInterval(pollTimer);
    };
  }, [report?.id, report?.status, useFixture]);

  const activeCitation = useMemo(
    () =>
      report?.citations.find((c) => c.index === activeCiteIndex) ??
      report?.citations[0] ??
      null,
    [activeCiteIndex, report],
  );

  // Sync URL query params (?cite=&step=) when viewing a report
  useEffect(() => {
    if (useFixture || !report) return;
    if (!shouldSyncInvestigationUrl(window.location.pathname, report.id)) return;
    const sp = new URLSearchParams();
    if (activeCiteIndex && report.citations.some((c) => c.index === activeCiteIndex)) {
      sp.set("cite", String(activeCiteIndex));
    }
    if (activeStepId && report.steps.some((s) => s.id === activeStepId)) {
      sp.set("step", activeStepId);
    }
    const query = sp.toString();
    const targetUrl = query
      ? `/dashboard/investigations/${encodeURIComponent(report.id)}?${query}`
      : `/dashboard/investigations/${encodeURIComponent(report.id)}`;
    window.history.replaceState(null, "", targetUrl);
  }, [activeCiteIndex, activeStepId, report, useFixture]);

  const selectCitation = useCallback(
    (index: number, stepId?: string) => {
      setActiveCiteIndex(index);
      if (stepId) {
        setActiveStepId(stepId);
      } else if (report) {
        const matchingStep = report.steps.find((s) => s.citationIndices.includes(index));
        if (matchingStep) setActiveStepId(matchingStep.id);
      }
      setMobileViewerOpen(true);
    },
    [report],
  );

  useEffect(() => {
    const container = codeContainerRef.current;
    if (!container || !activeCitation) return;
    const first = container.querySelector<HTMLElement>(
      `[data-code-line="${activeCitation.startLine}"]`,
    );
    if (first) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      first.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    }
  }, [activeCitation]);

  // Keyboard shortcuts: 1-9 citations, j/k steps, Esc, Cmd+K
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setGlobalSearchOpen(true);
        return;
      }

      if (e.key === "Escape") {
        setHistoryOpen(false);
        setScopeMenuOpen(false);
        setMobileViewerOpen(false);
        setMobileSidebarOpen(false);
        return;
      }

      if (isTyping || !report) return;

      if (/^[1-9]$/.test(e.key)) {
        const idx = Number.parseInt(e.key, 10);
        if (report.citations.some((c) => c.index === idx)) {
          e.preventDefault();
          selectCitation(idx);
        }
      } else if (e.key === "j" && report.steps.length > 0) {
        e.preventDefault();
        const curr = report.steps.findIndex((s) => s.id === activeStepId);
        const next = report.steps[(curr + 1) % report.steps.length]!;
        setActiveStepId(next.id);
        if (next.citationIndices[0]) selectCitation(next.citationIndices[0], next.id);
      } else if (e.key === "k" && report.steps.length > 0) {
        e.preventDefault();
        const curr = report.steps.findIndex((s) => s.id === activeStepId);
        const prev =
          report.steps[(curr - 1 + report.steps.length) % report.steps.length]!;
        setActiveStepId(prev.id);
        if (prev.citationIndices[0]) selectCitation(prev.citationIndices[0], prev.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeStepId, report, selectCitation]);

  async function handleStartInvestigation(promptText: string, parentId?: string) {
    if (!aiEnabled) {
      setSubmitError("AI Investigations are turned off for this workspace. Saved reports stay readable; new investigations and follow-ups are paused.");
      return;
    }
    if (selectedRepositoryExcluded) {
      setSubmitError("This repository is excluded from AI Investigations.");
      return;
    }
    if (useFixture || !promptText.trim() || isSubmitting) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const endpoint = parentId
        ? `/api/investigations/${encodeURIComponent(parentId)}/follow-up`
        : "/api/investigations";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: report?.workspaceId ?? workspaceId,
          repo: selectedRepo,
          question: promptText.trim(),
          scope: scopeChip ?? undefined,
          idempotencyKey: window.crypto.randomUUID(),
        }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.investigation) {
        setSubmitError(payload?.error?.message ?? "Unable to start investigation.");
        return;
      }
      const nextId = String(payload.investigation.id);
      const pending = buildPendingInvestigationReport({
        id: nextId,
        workspaceId: report?.workspaceId ?? workspaceId ?? "",
        repo: selectedRepo,
        branch: report?.branch ?? "main",
        question: promptText.trim(),
        scope: scopeChip ?? null,
        parentId: parentId ?? null,
      });
      setReport(pending);
      setLocalHistory((prev) => upsertInvestigationHistory(prev, pending));
      setActiveCiteIndex(0);
      setActiveStepId("");
      setHoveredCite(null);
      setHistoryOpen(false);
      setQuestion("");
      setScopeChip(null);
      setNewMode(false);
      router.push(`/dashboard/investigations/${encodeURIComponent(nextId)}`);
    } catch {
      setSubmitError("Network error while starting investigation.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCancel() {
    if (useFixture || !report) return;
    await fetch(`/api/investigations/${encodeURIComponent(report.id)}/cancel`, {
      method: "POST",
    });
  }

  async function handleRerun() {
    if (!aiEnabled || selectedRepositoryExcluded || useFixture || !report) return;
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/investigations/${encodeURIComponent(report.id)}/rerun`, {
        method: "POST",
      });
      const payload = await res.json();
      if (res.ok && payload.investigation) {
        const nextId = String(payload.investigation.id);
        const pending = buildPendingInvestigationReport({
          id: nextId,
          workspaceId: report.workspaceId,
          repo: report.repo,
          branch: report.branch,
          question: report.question,
          scope: report.scope,
          parentId: report.parentId,
        });
        setReport(pending);
        setLocalHistory((prev) => upsertInvestigationHistory(prev, pending));
        setActiveCiteIndex(0);
        setActiveStepId("");
        setHoveredCite(null);
        setHistoryOpen(false);
        router.push(`/dashboard/investigations/${encodeURIComponent(nextId)}`);
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  const resolvedStepCount = report?.steps.filter((s) => s.resolved).length ?? 0;
  const totalStepCount = report?.steps.length ?? 0;
  const inferredCount = report?.markers.filter((m) => m.kind === "inferred").length ?? 0;
  const notFoundCount = report?.markers.filter((m) => m.kind === "not_found").length ?? 0;

  const phases = useMemo(() => {
    if (!report) return [];
    const grouped = new Map<string, typeof report.steps[number][]>();
    for (const step of [...report.steps].sort((a, b) => a.order - b.order)) {
      const list = grouped.get(step.phase) ?? [];
      list.push(step);
      grouped.set(step.phase, list);
    }
    return [...grouped.entries()];
  }, [report]);

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return history.filter((item) => {
      if (historyRepoFilter && item.repo !== historyRepoFilter) return false;
      if (q && !item.question.toLowerCase().includes(q) && !item.repo.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [history, historyQuery, historyRepoFilter]);

  const activeRepoFullName = report?.repo ?? selectedRepo;
  const repoShortName = activeRepoFullName.split("/")[1] ?? activeRepoFullName;
  const sidebarRepos = repositories.map((r) => ({ id: r.id, fullName: r.fullName }));

  const isRunning =
    report &&
    (report.status === "QUEUED" ||
      report.status === "RETRIEVING" ||
      report.status === "REASONING" ||
      report.status === "VERIFYING");

  const codeLines = useMemo(() => {
    if (!activeCitation) return [];
    const raw = activeCitation.snippet.split(/\r?\n/);
    return raw.map((text, idx) => ({
      n: activeCitation.startLine + idx,
      text,
    }));
  }, [activeCitation]);

  return (
    <div
      className={`dashboard-page dash-canvas flex min-h-screen text-[#14131F] lg:h-screen lg:overflow-hidden ${fontClassName}`}
    >
      <DashboardSidebar
        user={user}
        repositories={sidebarRepos}
        selectedRepository={
          sidebarRepos.find((r) => r.fullName === activeRepoFullName) ??
          sidebarRepos[0] ?? { id: "acme-platform", fullName: activeRepoFullName }
        }
        workspaces={workspaces}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={`/dashboard/architecture?repo=${encodeURIComponent(activeRepoFullName)}${workspaceId ? `&workspace=${encodeURIComponent(workspaceId)}` : ""}`}
        investigationsHref={
          workspaceId
            ? `/dashboard/investigations?workspace=${encodeURIComponent(workspaceId)}`
            : "/dashboard/investigations"
        }
        activeItem="investigations"
        workspaceName={workspaceName}
        workspaceId={workspaceId}
        isDemoWorkspace={false}
        evolutionHref={`/dashboard/evolution?workspace=${encodeURIComponent(workspaceId ?? "")}&repo=${encodeURIComponent(activeRepoFullName)}`}
        onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(repo) => setSelectedRepo(repo.fullName)}
      />

      <div
        className={`flex min-w-0 flex-1 flex-col transition-[padding] duration-200 lg:h-screen lg:overflow-hidden ${
          sidebarCollapsed ? "lg:pl-16" : "lg:pl-[300px]"
        }`}
      >
        {/* 2.2 Topbar */}
        <header className="dash-topbar sticky top-0 z-30 flex min-h-[52px] shrink-0 items-center justify-between gap-4 border-b border-[#E5E3EE] bg-white px-4 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileSidebarOpen(true)}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#5D5C70] hover:bg-[#F0EFF6] lg:hidden"
            >
              <Menu aria-hidden="true" className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-1.5 truncate text-[13px] leading-[18px] text-[#5D5C70]">
              <span className="hidden sm:inline">{workspaceName}</span>
              <span className="hidden text-[#aaa9b8] sm:inline">/</span>
              <span className="hidden font-rt-mono text-[12px] font-medium text-[#5D5C70] sm:inline">
                {repoShortName}
              </span>
              <span className="hidden text-[#aaa9b8] sm:inline">/</span>
              <span className="text-[14px] leading-[20px] font-medium text-[#14131F]">
                Investigations
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen((c) => !c)}
              className={`inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-1 text-[12px] leading-[16px] font-medium transition-colors ${
                historyOpen
                  ? "dash-badge-indigo"
                  : "border-[#E5E3EE] bg-white text-[#14131F] hover:bg-[#F7F7FA]"
              }`}
            >
              <History aria-hidden="true" className="h-3.5 w-3.5" />
              <span>History</span>
            </button>

            <span className="hidden items-center gap-1.5 rounded-[6px] border border-[#E5E3EE] bg-[#F7F7FA] px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium text-[#5D5C70] xl:inline-flex">
              {activeRepoFullName} · {report?.branch ?? "main"} ·{" "}
              {report?.commit ? report.commit.slice(0, 7) : "HEAD"}
            </span>

            <button
              type="button"
              onClick={() => {
                setNewMode(true);
                setReport(null);
              }}
              className="dash-bg-accent inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[12px] leading-[16px] font-medium text-white transition-colors hover:bg-[#2226CA]"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>New investigation</span>
            </button>

            <button
              type="button"
              onClick={() => setGlobalSearchOpen(true)}
              aria-label="Open command palette"
              className="hidden items-center gap-1 rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium text-[#5D5C70] hover:bg-[#F7F7FA] sm:inline-flex"
            >
              <Command aria-hidden="true" className="h-3 w-3" />
              <span>K</span>
            </button>

            <DashboardProfileMenu user={user} />
          </div>
        </header>

        {/* Collapsible History Drawer */}
        {historyOpen ? (
          <section
            aria-label="Investigation history"
            className="shrink-0 border-b border-[#E5E3EE] bg-white px-4 py-2 lg:px-8"
          >
            <div className="mx-auto flex max-w-[1440px] flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={historyQuery}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                    placeholder="Filter history..."
                    className="rounded-[6px] border border-[#E5E3EE] bg-[#F7F7FA] px-2.5 py-1 text-xs outline-none focus:border-[#2A2FC9]"
                  />
                  <select
                    value={historyRepoFilter}
                    onChange={(e) => setHistoryRepoFilter(e.target.value)}
                    className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-xs text-[#5D5C70]"
                  >
                    <option value="">All repositories</option>
                    {repositories.map((r) => (
                      <option key={r.id} value={r.fullName}>
                        {r.fullName}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => setHistoryOpen(false)}
                  className="text-xs text-[#5D5C70] hover:text-[#14131F]"
                >
                  Close
                </button>
              </div>
              {filteredHistory.length ? (
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  {filteredHistory.slice(0, 6).map((item) => (
                    <Link
                      key={item.id}
                      href={`/dashboard/investigations/${encodeURIComponent(item.id)}`}
                      prefetch={false}
                      onClick={() => setHistoryOpen(false)}
                      className="rounded-[6px] border border-[#E5E3EE] bg-[#FAF9FD] p-2 transition-colors hover:border-[#2A2FC9]"
                    >
                      <p className="line-clamp-1 text-xs font-medium text-[#14131F]">
                        {item.question}
                      </p>
                      <div className="mt-1 flex items-center justify-between gap-2 font-rt-mono text-[11px] text-[#5D5C70]">
                        <span className="truncate">{item.repo} · {item.commit?.slice(0, 7) ?? "—"}</span>
                        <span className="shrink-0">{relativeTime(item.updatedAt)}</span>
                      </div>
                      {item.creatorLabel ? <p className="mt-1 text-[11px] leading-4 text-[#5D5C70]">Created by {item.creatorLabel}</p> : null}
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="py-2 text-xs text-[#5D5C70]">No investigations in history yet.</p>
              )}
            </div>
          </section>
        ) : null}

        {/* Main workspace */}
        {!report || newMode ? (
          <main className="relative flex flex-1 flex-col overflow-y-auto bg-[radial-gradient(ellipse_at_top,rgba(42,47,201,0.065),transparent_62%)] px-4 py-10 lg:px-8">
            <div className="mx-auto flex w-full max-w-[840px] flex-1 flex-col justify-center gap-6">
              {/* Hero header */}
              <div className="flex flex-col items-center gap-3 text-center">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {!aiEnabled ? (
                    <span className="dash-badge-indigo inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#2A2FC9]" />
                      AI Investigations paused
                    </span>
                  ) : selectedRepositoryExcluded ? (
                    <span className="dash-badge-amber inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#D97706]" />
                      Repository excluded
                    </span>
                  ) : !aiConfigured ? (
                    <span className="dash-badge-amber inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#D97706]" />
                      {aiStatus === "unavailable" ? "Ollama unavailable" : "AI provider not configured"}
                    </span>
                  ) : aiStatus === "operational" ? (
                    <span className="dash-badge-indigo inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                      Ollama operational
                    </span>
                  ) : null}
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E3EE] bg-white/90 px-3 py-1 text-xs font-medium text-[#5D5C70] shadow-xs">
                    <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />
                    Source-grounded · Line-verified
                  </span>
                </div>

                <h1 className="font-headline text-[28px] leading-[34px] font-semibold tracking-[-0.4px] text-[#14131F] sm:text-[32px] sm:leading-[38px]">
                  Start an AI Investigation
                </h1>
                <p className="max-w-[56ch] text-[14px] leading-[21px] text-[#5D5C70]">
                  Ask an architectural or behavioral question about an indexed repository. Every claim is verified against stored code and graph edges.
                </p>
              </div>

              {/* Elevated composer card */}
              <div className="overflow-hidden rounded-2xl border border-[#E5E3EE] bg-white shadow-[0_14px_40px_-18px_rgba(20,19,31,0.14)] transition-shadow focus-within:border-[#2A2FC9]/60 focus-within:shadow-[0_16px_44px_-16px_rgba(42,47,201,0.18)]">
                {/* Repository bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFEFF5] bg-[#FAF9FD] px-4 py-2.5 sm:px-5">
                  <label className="flex min-w-0 items-center gap-2 text-xs font-medium text-[#5D5C70]">
                    <FolderGit2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#2A2FC9]" />
                    <span className="shrink-0">Repository</span>
                    <select
                      value={selectedRepo}
                      onChange={(e) => setSelectedRepo(e.target.value)}
                      className="max-w-[280px] truncate rounded-lg border border-[#E5E3EE] bg-white px-2.5 py-1 font-rt-mono text-xs font-medium text-[#14131F] outline-none transition-colors hover:border-[#C7CBF7] focus:border-[#2A2FC9]"
                    >
                      {repositories.map((r) => (
                        <option key={r.id} value={r.fullName}>
                          {r.fullName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#E5E3EE] bg-white px-2 py-0.5 font-rt-mono text-[11px] text-[#5D5C70]">
                    <GitBranch aria-hidden="true" className="h-3 w-3 text-[#8E8DA0]" />
                    {repositories.find((r) => r.fullName === selectedRepo)?.branch ?? "main"}
                  </span>
                </div>

                {/* Question editor */}
                <div className="p-4 sm:p-5">
                  <textarea
                    rows={4}
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        if (aiEnabled && aiConfigured && !selectedRepositoryExcluded && question.trim() && !isSubmitting) {
                          void handleStartInvestigation(question);
                        }
                      }
                    }}
                    disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || isSubmitting}
                    placeholder={
                      !aiEnabled
                        ? "AI Investigations are paused for this workspace."
                        : selectedRepositoryExcluded
                          ? "This repository is excluded from AI Investigations."
                        : aiConfigured
                        ? "Ask a question about this repository... (e.g. Where are refund ledger entries written?)"
                        : aiProviderStatusMessage(aiStatus) ?? "AI provider unavailable."
                    }
                    className="w-full resize-none border-0 bg-transparent text-[14px] leading-[22px] text-[#14131F] outline-none placeholder:text-[#8E8DA0] disabled:opacity-60"
                  />

                  {submitError ? (
                    <p role="alert" className="mt-2 flex items-center gap-1.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                      <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <span>{submitError}</span>
                    </p>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#F0EFF6] pt-3">
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#767589]">
                      <span className="inline-flex items-center gap-1">
                        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />
                        Exact line citations
                      </span>
                      <span className="hidden items-center gap-1 sm:inline-flex">
                        <Blocks aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />
                        Graph-verified relationships
                      </span>
                      <span className="hidden font-rt-mono text-[11px] text-[#8E8DA0] md:inline">
                        ⌘/Ctrl + Enter
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || !question.trim() || isSubmitting}
                      onClick={() => void handleStartInvestigation(question)}
                      className="dash-bg-accent inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] leading-[18px] font-medium text-white shadow-[0_6px_16px_-6px_rgba(42,47,201,0.55)] transition-all hover:-translate-y-px hover:bg-[#2226CA] disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
                    >
                      <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>{isSubmitting ? "Starting..." : "Investigate"}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Starter prompts */}
              <div className="flex flex-col gap-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#767589]">
                  Suggested starting questions
                </p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {[
                    {
                      label: "Database client",
                      prompt: "How is the database client initialized?",
                      icon: Database,
                    },
                    {
                      label: "Authentication",
                      prompt: "Which file initializes authentication?",
                      icon: ShieldCheck,
                    },
                    {
                      label: "Configuration",
                      prompt: "Where is application configuration loaded?",
                      icon: Settings2,
                    },
                    {
                      label: "Server startup",
                      prompt: "Where does the application server start?",
                      icon: Terminal,
                    },
                  ].map((starter) => {
                    const Icon = starter.icon;
                    return (
                      <button
                        key={starter.prompt}
                        type="button"
                        disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || isSubmitting}
                        onClick={() => setQuestion(starter.prompt)}
                        className="group flex items-start justify-between gap-3 rounded-xl border border-[#E5E3EE] bg-white/85 px-3.5 py-3 text-left transition-all hover:border-[#C7CBF7] hover:bg-white hover:shadow-xs disabled:cursor-not-allowed disabled:opacity-55"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#F3F4FE] text-[#2A2FC9] transition-colors group-hover:bg-[#2A2FC9] group-hover:text-white">
                            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#767589]">
                              {starter.label}
                            </p>
                            <p className="mt-0.5 text-[13px] leading-[18px] font-medium text-[#14131F]">
                              {starter.prompt}
                            </p>
                          </div>
                        </div>
                        <ArrowUpRight aria-hidden="true" className="mt-1 h-3.5 w-3.5 shrink-0 text-[#9A99AC] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[#2A2FC9]" />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Recent investigations strip */}
              {history.length > 0 ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#767589]">
                      Recent investigations
                    </p>
                    <button
                      type="button"
                      onClick={() => setHistoryOpen(true)}
                      className="text-xs font-medium text-[#2A2FC9] hover:underline"
                    >
                      View all ({history.length})
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {history.slice(0, 3).map((item) => (
                      <Link
                        key={item.id}
                        href={`/dashboard/investigations/${encodeURIComponent(item.id)}`}
                        prefetch={false}
                        className="group flex flex-col justify-between gap-2 rounded-xl border border-[#E5E3EE] bg-white/85 p-3 transition-all hover:border-[#C7CBF7] hover:bg-white hover:shadow-xs"
                      >
                        <p className="line-clamp-2 text-[13px] leading-[18px] font-medium text-[#14131F] group-hover:text-[#2A2FC9]">
                          {item.question}
                        </p>
                        <div className="flex items-center justify-between gap-2 font-rt-mono text-[11px] text-[#767589]">
                          <span className="truncate">{item.repo.split("/").pop() ?? item.repo}</span>
                          <span className="shrink-0">{relativeTime(item.updatedAt)}</span>
                        </div>
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </main>
        ) : (
          <main className="mx-auto grid min-h-0 w-full max-w-[1440px] flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[58fr_42fr] lg:overflow-hidden lg:px-8">
            {/* Left pane (~58%): investigation report */}
            <section
              aria-label="Investigation report"
              className="dash-panel flex min-h-0 flex-col overflow-hidden"
            >
              <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
                {/* Report header */}
                <div className="flex flex-col gap-2 border-b border-[#E5E3EE] pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-rt-mono text-[12px] leading-[16px] font-medium text-[#5D5C70]">
                    <span>
                      {report.repo} · {report.branch} ·{" "}
                      {report.commit ? report.commit.slice(0, 7) : "unindexed"}
                    </span>
                    <span className="flex items-center gap-2">
                      <span>
                        {resolvedStepCount} resolved · {inferredCount} inferred · {notFoundCount}{" "}
                        not found
                      </span>
                      {report.retrievedFileCount > 0 ? (
                        <span className="dash-badge-neutral rounded-full px-2 py-0.5 text-[11px]">
                          Based on {report.retrievedFileCount} files, {report.retrievedLineCount}{" "}
                          lines
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <h1 className="font-headline text-[20px] leading-[28px] font-semibold tracking-[-0.25px] text-[#14131F]">
                    {report.question}
                  </h1>
                  {report.evidenceChanged ? (
                    <div className="dash-badge-amber flex items-center justify-between gap-2 rounded-[6px] px-3 py-1.5 text-xs">
                      <span>
                        Source evidence changed since this investigation ran.
                      </span>
                      <button
                        type="button"
                        disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || isSubmitting}
                        onClick={() => void handleRerun()}
                        title={!aiEnabled ? "AI Investigations are turned off for this workspace" : selectedRepositoryExcluded ? "This repository is excluded from AI Investigations" : undefined}
                        className="inline-flex items-center gap-1 font-medium underline disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <RefreshCw aria-hidden="true" className="h-3 w-3" />
                        Run again
                      </button>
                    </div>
                  ) : null}
                </div>

                {isRunning ? (
                  <div
                    role="status"
                    aria-live="polite"
                    className="rounded-[8px] border border-[#C7CBF7] bg-[#F8F8FF] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[#2A2FC9]">
                        Investigating ({report.stage})…
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCancel()}
                        className="rounded-[6px] border border-[#E5E3EE] bg-white px-2.5 py-1 text-xs font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                      >
                        Cancel
                      </button>
                    </div>
                    <p className="mt-1 text-xs text-[#5D5C70]">
                      Considered {report.retrievedFileCount} files ({report.retrievedLineCount}{" "}
                      lines). Claims appear only after server-side citation verification.
                    </p>
                  </div>
                ) : report.status === "FAILED" || report.status === "CANCELLED" ? (
                  <div
                    role="alert"
                    className="rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] p-4 text-xs text-[#92400E]"
                  >
                    {report.errorMessage ??
                      (report.status === "CANCELLED"
                        ? "Investigation was cancelled."
                        : "No verified answer found.")}
                  </div>
                ) : (
                  <>
                    {/* Short answer */}
                    <div className="flex max-w-[68ch] flex-col gap-2">
                      <h2 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                        Short answer
                      </h2>
                      <p className="text-[15px] leading-[24px] text-[#14131F]">
                        {report.shortAnswer.length ? report.shortAnswer.map((seg, idx) => (
                          <span key={idx}>
                            {idx > 0 ? " " : ""}
                            {renderInlineCodeCopy(seg.text)}
                            {seg.citationIndex ? <button
                              type="button"
                              onClick={() => selectCitation(seg.citationIndex!)}
                              onMouseEnter={() => {
                                const cite = report.citations.find((c) => c.index === seg.citationIndex);
                                if (!cite) return;
                                hoverTimerRef.current = window.setTimeout(() => setHoveredCite(cite), 300);
                              }}
                              onMouseLeave={() => {
                                if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
                                setHoveredCite(null);
                              }}
                              title={seg.basis === "RELATIONSHIP" ? "Confirmed relationship" : "Direct source observation"}
                              aria-label={`Open citation ${seg.citationIndex}`}
                              className={`mx-1 inline-flex items-center rounded-[5px] border px-1.5 py-0.5 font-rt-mono text-[11px] leading-[15px] font-semibold transition-colors ${
                                activeCiteIndex === seg.citationIndex ? "inv-cite-active" : "border-[#D7D5E8] bg-[#F5F4FB] text-[#2A2FC9] hover:border-[#2A2FC9]"
                              }`}
                            >[{seg.citationIndex}]</button> : null}
                          </span>
                        )) : <span className="text-[#5D5C70]">No answer text passed citation verification.</span>}
                      </p>
                    </div>

                    {/* Execution path */}
                    {phases.length > 0 ? (
                      <div className="flex flex-col gap-2 border-t border-[#E5E3EE] pt-4">
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                            Execution path
                          </h2>
                          <span className="text-[12px] leading-[16px] text-[#5D5C70]">
                            {resolvedStepCount === totalStepCount
                              ? `All ${totalStepCount} steps resolved from code`
                              : `${resolvedStepCount} of ${totalStepCount} steps resolved`}
                          </span>
                        </div>

                        <div className="flex flex-col gap-3">
                          {phases.map(([phaseName, phaseSteps]) => (
                            <div key={phaseName} className="flex flex-col gap-1">
                              <h3 className="text-[12px] leading-[16px] font-medium text-[#5D5C70]">
                                {phaseName}
                              </h3>
                              <ol className="ml-[10px] flex flex-col gap-2 border-l border-[#E5E3EE] pl-4">
                                {phaseSteps.map((step) => {
                                  const isActive = step.id === activeStepId;
                                  const primaryCiteIdx = step.citationIndices[0];
                                  const primaryCite = report.citations.find(
                                    (c) => c.index === primaryCiteIdx,
                                  );
                                  const fileName =
                                    primaryCite?.filePath.split("/").pop() ?? "";
                                  return (
                                    <li key={step.id} className="step-item relative">
                                      <span className={`step-dot absolute -left-[25px] top-[7px] z-10 flex h-4 w-4 items-center justify-center rounded-full font-rt-mono text-[10px] ${isActive ? "bg-[#2A2FC9] text-white" : "border border-[#E5E3EE] bg-white text-[#5D5C70]"}`}>
                                        {step.order}
                                      </span>
                                      <button
                                        type="button"
                                        aria-pressed={isActive}
                                        onClick={() => {
                                          setActiveStepId(step.id);
                                          if (primaryCiteIdx) selectCitation(primaryCiteIdx, step.id);
                                        }}
                                        className={`flex w-full flex-col gap-1 rounded-[8px] border border-transparent px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${isActive ? "inv-step-active" : "hover:bg-[#FAF9FD]"}`}
                                      >
                                        <span className="flex w-full min-w-0 items-baseline justify-between gap-3">
                                          <span className="text-[15px] leading-[22px] font-semibold tracking-[-0.1px] text-[#14131F]">{step.heading}</span>
                                          <span className="flex shrink-0 items-center gap-2">
                                            {!step.resolved ? <span className="dash-badge-amber rounded-full px-2 py-0.5 text-[10px] font-medium">Unverified</span> : null}
                                            {primaryCite ? <span title={`${primaryCite.filePath} L${primaryCite.startLine}-${primaryCite.endLine}`} className="max-w-[210px] truncate font-rt-mono text-[12px] leading-[16px] font-medium text-[#2A2FC9]">[{primaryCite.index}] {fileName} L{primaryCite.startLine}-{primaryCite.endLine}</span> : null}
                                          </span>
                                        </span>
                                        <span className="text-[13px] leading-[19px] text-[#5D5C70]">{renderInlineCodeCopy(step.description)}</span>
                                      </button>
                                    </li>
                                  );
                                })}
                              </ol>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Inferred / Not found markers */}
                    {report.markers.length > 0 ? (
                      <div className="flex flex-col gap-2 border-t border-[#E5E3EE] pt-4">
                        {report.markers.map((marker) => (
                          <div
                            key={marker.id}
                            className={`flex flex-col gap-1 py-1 pl-4 ${
                              marker.kind === "inferred" ? "marker-inferred" : "marker-notfound"
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-[12px] leading-[16px] font-medium tracking-[0.2px] text-[#14131F]">
                                {marker.title}
                              </span>
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${
                                  marker.kind === "inferred"
                                    ? "dash-badge-amber"
                                    : "dash-badge-neutral"
                                }`}
                              >
                                {marker.kind === "inferred" ? "Inferred" : "Not found"}
                              </span>
                            </div>
                            <p className="text-[13px] leading-[18px] text-[#5D5C70]">
                              {renderInlineCodeCopy(marker.body)}
                            </p>
                            {marker.citationIndices?.map((index) => (
                              <button key={index} type="button" onClick={() => selectCitation(index)}
                                className="self-start font-rt-mono text-xs text-[#2A2FC9] underline">
                                Source [{index}]
                              </button>
                            ))}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {/* Suggested follow-ups */}
                    {report.suggestedFollowUps.length > 0 ? (
                      <div className="flex flex-col gap-1.5 border-t border-[#E5E3EE] pt-4 pb-1">
                        <h2 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                          Suggested follow-up investigations
                        </h2>
                        <div className="flex flex-wrap gap-1.5">
                          {report.suggestedFollowUps.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || isSubmitting}
                              onClick={() => void handleStartInvestigation(chip, report.id)}
                              className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-left text-[13px] leading-[18px] text-[#14131F] transition-colors hover:border-[#2A2FC9] disabled:opacity-60"
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </div>

              {/* Pinned follow-up composer */}
              <div className="relative flex shrink-0 items-center gap-2 border-t border-[#E5E3EE] bg-white px-4 py-2">
                {scopeChip ? (
                  <span className="dash-badge-indigo inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-rt-mono text-[11px]">
                    @{scopeChip}
                    <button type="button" onClick={() => setScopeChip(null)}>
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </span>
                ) : null}
                <div className="flex min-w-0 flex-1 items-center rounded-[6px] border border-[#E5E3EE] bg-[#FAF9FD] px-2 py-1 focus-within:border-[#2A2FC9]">
                  <input
                    value={question}
                    onChange={(e) => {
                      const v = e.target.value;
                      setQuestion(v);
                      if (v.endsWith("@")) setScopeMenuOpen(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleStartInvestigation(question, report.id);
                      }
                    }}
                    disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || isSubmitting}
                    placeholder={!aiEnabled ? "AI Investigations are paused for this workspace." : selectedRepositoryExcluded ? "This repository is excluded from AI Investigations." : "Ask a follow-up... @ to set scope"}
                    className="w-full min-w-0 bg-transparent text-[13px] leading-[18px] text-[#14131F] outline-none placeholder:text-[#5D5C70]/70"
                  />
                </div>
                <button
                  type="button"
                  disabled={!aiEnabled || !aiConfigured || selectedRepositoryExcluded || !question.trim() || isSubmitting}
                  onClick={() => void handleStartInvestigation(question, report.id)}
                  className="dash-bg-accent inline-flex items-center gap-1 rounded-[6px] px-4 py-1 text-[12px] leading-[16px] font-medium text-white hover:bg-[#2226CA] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send aria-hidden="true" className="h-3 w-3" />
                  <span>Send</span>
                </button>

                {scopeMenuOpen ? (
                  <div className="absolute bottom-full left-4 z-40 mb-2 w-64 rounded-[8px] border border-[#E5E3EE] bg-white p-1.5 shadow-lg">
                    <p className="px-2 py-1 text-[11px] font-semibold uppercase text-[#5D5C70]">
                      Scope to repository
                    </p>
                    {repositories.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setScopeChip(r.fullName);
                          setQuestion((q) => q.replace(/@$/, ""));
                          setScopeMenuOpen(false);
                        }}
                        className="block w-full truncate rounded px-2 py-1 text-left font-rt-mono text-xs hover:bg-[#EEF0FF]"
                      >
                        {r.fullName}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </section>

            {/* Right pane (~42%): source evidence viewer */}
            <aside
              aria-label="Source evidence viewer"
              className={`dash-panel min-h-0 flex-col overflow-hidden lg:flex ${
                mobileViewerOpen
                  ? "fixed inset-x-3 bottom-3 top-16 z-40 flex lg:static"
                  : "hidden lg:flex"
              }`}
            >
              {activeCitation ? (
                <>
                  {/* Fixed header */}
                  <div className="flex shrink-0 flex-col gap-2 border-b border-[#E5E3EE] bg-white px-4 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setMobileViewerOpen(false)}
                          className="rounded border border-[#E5E3EE] px-2 py-0.5 text-xs lg:hidden"
                        >
                          Back
                        </button>
                        <span
                          title={activeCitation.filePath}
                          className="truncate font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F]"
                        >
                          {activeCitation.filePath}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-rt-mono text-[12px] leading-[16px] text-[#5D5C70]">
                          {activeCitation.commitSha?.slice(0, 7) ?? report.commit?.slice(0, 7) ?? "HEAD"}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] leading-[16px] font-medium ${
                            activeCitation.verificationStatus === "RESOLVED"
                              ? "dash-badge-ready"
                              : "dash-badge-amber"
                          }`}
                        >
                          <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                          {activeCitation.verificationStatus === "RESOLVED"
                            ? "Resolved"
                            : "Inferred"}
                        </span>
                      </div>
                    </div>

                    <div className="font-rt-mono text-[11px] text-[#5D5C70]">
                      {activeCitation.repositoryName ?? report.repo} · {activeCitation.evidenceType === "RELATIONSHIP" ? "Confirmed relationship" : "Source"}
                      {activeCitation.relationship ? ` · ${activeCitation.relationship.source} ${activeCitation.relationship.type} ${activeCitation.relationship.target}` : ""}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        title={activeCitation.symbol ?? undefined}
                        className="truncate font-rt-mono text-[12px] leading-[16px] font-medium text-[#5D5C70]"
                      >
                        [{activeCitation.index}] {activeCitation.symbol ?? "Excerpt"} · L
                        {activeCitation.startLine}-{activeCitation.endLine}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          title="Copy link to citation"
                          onClick={() => {
                          const params = new URLSearchParams({ cite: String(activeCitation.index) });
                          if (activeStepId) params.set("step", activeStepId);
                          const url = `${window.location.origin}/dashboard/investigations/${encodeURIComponent(report.id)}?${params.toString()}`;
                            void navigator.clipboard?.writeText(url);
                            setToast("Link copied");
                          }}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#E5E3EE] bg-white px-2 py-0.5 text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                        >
                          <Copy aria-hidden="true" className="h-3 w-3" />
                        </button>
                        <Link
                          href={`/dashboard/search?workspace=${encodeURIComponent(report.workspaceId)}&repo=${encodeURIComponent(report.repo)}&file=${encodeURIComponent(activeCitation.filePath)}&line=${activeCitation.startLine}`}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#E5E3EE] bg-white px-2 py-0.5 text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                        >
                          <Code2 aria-hidden="true" className="h-3 w-3" />
                          <span>Current file</span>
                        </Link>
                        {activeCitation.commitSha && /^[a-f0-9]{40}$/i.test(activeCitation.commitSha)
                          && /^[\w.-]+\/[\w.-]+$/.test(report.repo) ? (
                          <a
                            href={`https://github.com/${report.repo}/blob/${activeCitation.commitSha}/${activeCitation.filePath.split("/").map(encodeURIComponent).join("/")}#L${activeCitation.startLine}-L${activeCitation.endLine}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center rounded-[4px] border border-[#E5E3EE] bg-white px-2 py-0.5 text-[12px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                          >View at commit</a>
                        ) : null}
                        <Link
                          href={`/dashboard/architecture?workspace=${encodeURIComponent(report.workspaceId)}&repo=${encodeURIComponent(report.repo)}&q=${encodeURIComponent(activeCitation.symbol ?? activeCitation.filePath)}`}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#E5E3EE] bg-white px-2 py-0.5 text-[12px] leading-[16px] font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                        >
                          <Blocks aria-hidden="true" className="h-3 w-3" />
                          <span>Show in architecture</span>
                        </Link>
                      </div>
                    </div>
                  </div>

                  {/* Scrollable code body */}
                  <div
                    ref={codeContainerRef}
                    tabIndex={0}
                    className="inv-code-bg min-h-0 flex-1 overflow-auto py-2 font-rt-mono text-[12px] leading-[1.625] focus-visible:outline-none"
                  >
                    {codeLines.map((line) => (
                      <div
                        key={line.n}
                        data-code-line={line.n}
                        className="code-line-active grid grid-cols-[40px_1fr] px-2 py-[2px] whitespace-pre"
                      >
                        <span className="select-none pr-4 text-right text-[#2A2FC9]">
                          {line.n}
                        </span>
                        <span className="text-[#14131F]">{renderCodeTokens(line.text)}</span>
                      </div>
                    ))}
                  </div>

                  {/* Fixed footer */}
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#E5E3EE] bg-white px-4 py-1">
                    <span className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                      Citations
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {report.citations.map((cite) => (
                        <button
                          key={cite.index}
                          type="button"
                          onClick={() => selectCitation(cite.index)}
                          aria-label={`Citation ${cite.index}, ${cite.filePath} lines ${cite.startLine} to ${cite.endLine}, ${cite.verificationStatus.toLowerCase()}`}
                          className={`rounded-[4px] border px-2 py-0.5 font-rt-mono text-[12px] leading-[16px] font-medium transition-colors ${
                            cite.index === activeCiteIndex
                              ? "inv-cite-active"
                              : "border-[#E5E3EE] bg-white text-[#14131F] hover:border-[#2A2FC9]"
                          }`}
                        >
                          [{cite.index}]
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center p-8 text-center text-xs text-[#5D5C70]">
                  Select a citation to inspect verified source evidence.
                </div>
              )}
            </aside>
          </main>
        )}
      </div>

      {/* Hover citation preview popover */}
      {hoveredCite ? (
        <div
          role="tooltip"
          className="pointer-events-none fixed bottom-16 left-8 z-50 max-w-md rounded-[8px] border border-[#E5E3EE] bg-white p-2.5 shadow-lg"
        >
          <p className="font-rt-mono text-[11px] font-medium text-[#2A2FC9]">
            [{hoveredCite.index}] {hoveredCite.filePath} L{hoveredCite.startLine}-
            {hoveredCite.endLine}
          </p>
          <pre className="mt-1 max-h-24 overflow-hidden font-rt-mono text-[11px] text-[#14131F]">
            {hoveredCite.snippet.split(/\r?\n/).slice(0, 4).join("\n")}
          </pre>
        </div>
      ) : null}

      {toast ? (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 rounded-[8px] border border-[#C7CBF7] bg-white px-3 py-1.5 text-xs font-medium text-[#2A2FC9] shadow-lg"
        >
          {toast}
        </div>
      ) : null}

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
