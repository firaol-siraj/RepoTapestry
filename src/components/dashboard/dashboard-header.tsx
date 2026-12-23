"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Bell,
  Check,
  ChevronDown,
  CircleHelp,
  Code2,
  Command,
  FileSearch,
  GitFork,
  Search,
  Settings2,
  Sparkles,
} from "lucide-react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import {
  type DashboardInvestigation,
  type DashboardNotification,
  DEMO_INVESTIGATIONS,
  DEMO_NOTIFICATIONS,
  DEMO_REPOSITORIES,
  DEMO_SYMBOL_RESULTS,
  type DashboardSymbolResult,
} from "@/components/dashboard/dashboard-data";

export interface DashboardUser {
  readonly name: string;
  readonly email: string;
}

export interface DashboardSearchSelection {
  readonly repositoryId: string;
  readonly question?: string;
}

export interface DashboardSearchRepository {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly branch: string;
  readonly commit: string | null;
  readonly files: number | null;
  readonly aiExcluded?: boolean;
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    return `${words[0]?.[0] ?? ""}${words.at(-1)?.[0] ?? ""}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export function DashboardProfileMenu({
  user,
  placement = "below",
  collapsed = false,
}: {
  user: DashboardUser;
  placement?: "above" | "below";
  collapsed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const initials = getInitials(user.name || user.email);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        aria-label={`${initials}${user.name}@${user.email.split("@")[0]} profile menu`}
        title={collapsed ? "Profile menu" : undefined}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={`flex w-full items-center gap-3 rounded-xl text-left transition-colors duration-150 hover:bg-[#e9e8f1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] ${collapsed ? "p-2 lg:justify-center" : "p-2"}`}
      >
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#dedfff] text-xs font-semibold text-[#2226ca]">
          {initials}
        </span>
        <span className={`min-w-0 flex-1 ${collapsed ? "lg:hidden" : ""}`}>
            <span className="block truncate text-sm font-medium text-[#191925]">{user.name}</span>
            <span className="block truncate text-xs text-[#626278]">@{user.email.split("@")[0]}</span>
        </span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-[#73738b] ${collapsed ? "lg:hidden" : ""}`} />
      </button>
      {open ? (
        <div
          role="menu"
          className={`absolute z-50 w-64 rounded-xl border border-[#e1e0ed] bg-white p-2 shadow-[0_16px_42px_-18px_rgba(29,29,52,0.28)] ${placement === "above" ? "bottom-full left-0 mb-2" : "right-0 top-full mt-2"}`}
        >
          <div className="border-b border-[#eeedf4] px-3 py-2.5">
            <p className="truncate text-sm font-semibold text-[#191925]">{user.name}</p>
            <p className="truncate text-xs text-[#69697e]">{user.email}</p>
          </div>
          <Link role="menuitem" href="/workspaces" onClick={() => setOpen(false)} className="mt-1 flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-[#454555] transition-colors hover:bg-[#f5f4fa] hover:text-[#191925]">
            <CircleHelp aria-hidden="true" className="h-4 w-4" /> Workspace access
          </Link>
          <div className="mt-1 border-t border-[#eeedf4] pt-2 [&>button]:w-full [&>button]:text-left">
            <SignOutButton />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function DashboardHeader({
  user,
  onOpenSearch,
  onOpenEvidence,
  mobileMenuButton,
  workspaceName = "acme-eng",
  subBreadcrumb,
  pageTitle = "Overview",
  notifications = DEMO_NOTIFICATIONS,
  compactSearch = false,
  compact = false,
  showAccountControls = true,
  searchLabel = "Search codebase, symbols, and commits",
  rightUtilityExtra,
}: {
  user: DashboardUser;
  onOpenSearch: () => void;
  onOpenEvidence?: () => void;
  mobileMenuButton: ReactNode;
  workspaceName?: string;
  subBreadcrumb?: string;
  pageTitle?: string;
  notifications?: readonly DashboardNotification[];
  compactSearch?: boolean;
  compact?: boolean;
  showAccountControls?: boolean;
  searchLabel?: string;
  rightUtilityExtra?: ReactNode;
}) {
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [hasUnread, setHasUnread] = useState(notifications.length > 0);
  const notificationRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!notificationsOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !notificationRef.current?.contains(event.target)) {
        setNotificationsOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setNotificationsOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [notificationsOpen]);

  return (
    <header className={`sticky top-0 z-30 flex ${compact ? "h-[52px] px-4 lg:px-6" : "h-[66px] px-4 sm:px-7 xl:px-10"} items-center justify-between border-b border-[#e4e3ed] bg-white/95 backdrop-blur-sm`}>
      <div className="flex min-w-0 items-center gap-3">
        {mobileMenuButton}
        <div className="flex min-w-0 items-center gap-1 truncate text-[13px] leading-[18px] text-[#5D5C70]">
          <span className="hidden sm:inline">{workspaceName}</span>
          <span className="hidden px-0.5 text-[#aaa9b8] sm:inline">/</span>
          {subBreadcrumb ? (
            <>
              <span className="hidden font-rt-mono text-[12px] font-medium text-[#5D5C70] sm:inline">{subBreadcrumb}</span>
              <span className="hidden px-0.5 text-[#aaa9b8] sm:inline">/</span>
            </>
          ) : null}
          <span className="text-[14px] leading-[20px] font-medium text-[#14131F]">{pageTitle}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {rightUtilityExtra}
        <button
          type="button"
          onClick={onOpenSearch}
          className={
            compactSearch
              ? "inline-flex h-8 items-center gap-1 rounded-xl border border-[#e5e3ee] bg-white px-2 py-1 font-rt-mono text-xs font-medium text-[#5d5c70] transition-colors hover:border-[#c9c7dc] hover:bg-[#fbfaff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
              : "flex h-11 w-11 items-center justify-center rounded-xl border border-[#e2e1ed] bg-white text-[#626278] transition-colors hover:border-[#c9c7dc] hover:bg-[#fbfaff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] sm:w-[min(388px,35vw)] sm:justify-start sm:gap-2 sm:px-4"
          }
          aria-label={searchLabel}
        >
          {compactSearch ? (
            <>
              <Command aria-hidden="true" className="h-3 w-3" />
              <span>K</span>
            </>
          ) : (
            <>
              <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span className="hidden truncate text-sm sm:inline">Search codebase, symbols, commits...</span>
              <kbd className="ml-auto hidden items-center gap-1 rounded-md border border-[#e3e2ed] bg-[#f8f7fb] px-1.5 py-1 font-rt-mono text-[10px] text-[#626278] sm:inline-flex"><Command aria-hidden="true" className="h-3 w-3" />K</kbd>
            </>
          )}
        </button>

        {showAccountControls ? <>
        <div ref={notificationRef} className="relative">
          <button
            type="button"
            aria-label={hasUnread ? "Notifications, unread activity" : "Notifications"}
            aria-expanded={notificationsOpen}
            onClick={() => setNotificationsOpen((current) => !current)}
            className="relative flex h-10 w-10 items-center justify-center rounded-full border border-[#e2e1ed] bg-white text-[#5d5d74] transition-colors hover:bg-[#f7f6fb] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5]"
          >
            <Bell aria-hidden="true" className="h-[18px] w-[18px]" />
            {hasUnread ? <span aria-hidden="true" className="absolute right-[9px] top-[8px] h-2 w-2 rounded-full border border-white bg-[#3730d5]" /> : null}
          </button>
          {notificationsOpen ? (
            <div role="dialog" aria-label="Notifications" className="absolute right-0 top-full z-50 mt-2 w-[min(380px,calc(100vw-24px))] overflow-hidden rounded-2xl border border-[#e1e0ed] bg-white shadow-[0_18px_48px_-18px_rgba(29,29,52,0.25)]">
              <div className="flex items-center justify-between border-b border-[#eeedf4] px-4 py-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#191925]">Notifications</h2>
                  <p className="mt-0.5 text-xs text-[#77778c]">Recent workspace activity</p>
                </div>
                {hasUnread ? <button type="button" onClick={() => setHasUnread(false)} className="rounded-md px-2 py-1 text-xs font-medium text-[#3029c9] hover:bg-[#f2f1ff]">Mark all read</button> : <span className="inline-flex items-center gap-1 text-xs text-[#77778c]"><Check aria-hidden="true" className="h-3.5 w-3.5" /> All caught up</span>}
              </div>
              {notifications.length ? <ul className="divide-y divide-[#f0eff5]">
                {notifications.map((notification) => (
                  <li key={notification.id}>
                    <button type="button" onClick={() => { setNotificationsOpen(false); if (notification.kind === "evidence") onOpenEvidence?.(); }} className="flex w-full gap-3 px-4 py-3 text-left transition-colors hover:bg-[#faf9fd]">
                      <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${notification.kind === "evidence" ? "bg-[#f3a42e]" : notification.kind === "indexing" ? "bg-[#3730d5]" : "bg-[#35b992]"}`} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2 text-sm font-medium text-[#22222f]"><span>{notification.title}</span><span className="shrink-0 text-xs font-normal text-[#77778c]">{notification.time}</span></span>
                        <span className="mt-1 block text-xs leading-5 text-[#626278]">{notification.detail}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul> : <p className="px-5 py-8 text-center text-xs text-[#77778c]">No repository notifications yet.</p>}
              {notifications.length ? <div className="border-t border-[#eeedf4] px-4 py-2.5 text-center"><button type="button" onClick={() => setHasUnread(false)} className="text-xs font-medium text-[#3029c9] hover:underline">Mark notifications as read</button></div> : null}
            </div>
          ) : null}
        </div>

        <DashboardProfileMenu user={user} />
        </> : null}
      </div>
    </header>
  );
}

interface SearchResult {
  readonly id: string;
  readonly type: "Repository" | "Investigation" | "Symbol" | "Page";
  readonly title: string;
  readonly detail: string;
  readonly repositoryId?: string;
  readonly question?: string;
  readonly href?: string;
}

export function DashboardSearchDialog({
  open,
  onClose,
  onChoose,
  repositoryResults,
  investigationResults,
  symbolResults,
  settingsHref = "/dashboard/settings",
  settingsTitle = "Settings > General",
}: {
  open: boolean;
  onClose: () => void;
  onChoose: (selection: DashboardSearchSelection) => void;
  repositoryResults?: readonly DashboardSearchRepository[];
  investigationResults?: readonly DashboardInvestigation[];
  symbolResults?: readonly DashboardSymbolResult[];
  settingsHref?: string;
  settingsTitle?: string;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo<SearchResult[]>(() => {
    const repositories: SearchResult[] = (repositoryResults ?? DEMO_REPOSITORIES).map((repository) => ({
      id: `repo-${repository.id}`,
      type: "Repository",
      title: repository.fullName,
      detail: `${repository.branch} · ${repository.files === null ? "file count unavailable" : `${repository.files.toLocaleString()} files`} · ${repository.commit ?? "not indexed"}`,
      repositoryId: repository.id,
    }));
    const investigations: SearchResult[] = (investigationResults ?? DEMO_INVESTIGATIONS).map((investigation) => ({
      id: `investigation-${investigation.id}`,
      type: "Investigation",
      title: investigation.question,
      detail: `${investigation.repository} · ${investigation.evidenceCount} evidence sources`,
      repositoryId: (repositoryResults ?? DEMO_REPOSITORIES).find((repository) => repository.fullName === investigation.repository)?.id ?? (repositoryResults ?? DEMO_REPOSITORIES)[0]?.id ?? DEMO_REPOSITORIES[0]!.id,
      question: investigation.question,
    }));
    const symbols: SearchResult[] = (symbolResults ?? DEMO_SYMBOL_RESULTS).map((symbol) => ({
      id: `symbol-${symbol.id}`,
      type: "Symbol",
      title: symbol.name,
      detail: `${symbol.location} · ${symbol.repository}`,
      repositoryId: symbol.repositoryId,
      question: `Explain ${symbol.name} and its dependencies.`,
    }));
    const pages: SearchResult[] = [{
      id: "page-settings-general",
      type: "Page",
      title: settingsTitle,
      detail: "Workspace settings",
      href: settingsHref,
    }];
    const allResults = [...pages, ...repositories, ...symbols, ...investigations];
    const normalized = query.trim().toLowerCase();
    return (normalized
      ? allResults.filter((result) => `${result.title} ${result.detail}`.toLowerCase().includes(normalized))
      : allResults
    ).slice(0, 8);
  }, [query, repositoryResults, investigationResults, symbolResults, settingsHref, settingsTitle]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;

  function close() {
    setQuery("");
    setActiveIndex(0);
    onClose();
  }

  function choose(result: SearchResult) {
    if (result.href) {
      window.location.assign(result.href);
      close();
      return;
    }
    onChoose({ repositoryId: result.repositoryId ?? "", question: result.question });
    close();
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center bg-[#171724]/35 px-3 pt-[12vh] backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="dashboard-search-title" className="w-full max-w-[620px] overflow-hidden rounded-2xl border border-[#dddbea] bg-white shadow-[0_28px_80px_-28px_rgba(22,22,40,0.45)]">
        <h2 id="dashboard-search-title" className="sr-only">Search codebase</h2>
        <div className="flex items-center gap-3 border-b border-[#eeedf4] px-5 py-4">
          <Search aria-hidden="true" className="h-5 w-5 shrink-0 text-[#65657a]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={(event) => {
              if (event.key === "Escape") close();
              if (event.key === "ArrowDown" && results.length > 0) { event.preventDefault(); setActiveIndex((index) => (index + 1) % results.length); }
              if (event.key === "ArrowUp" && results.length > 0) { event.preventDefault(); setActiveIndex((index) => (index - 1 + results.length) % results.length); }
              if (event.key === "Enter" && results[activeIndex]) { event.preventDefault(); choose(results[activeIndex]); }
            }}
            placeholder="Search repositories, investigations, symbols..."
            className="min-w-0 flex-1 bg-transparent text-sm text-[#191925] outline-none placeholder:text-[#89899c]"
          />
          <kbd className="rounded-md border border-[#e4e3ed] bg-[#f8f7fb] px-2 py-1 font-rt-mono text-[10px] text-[#77778c]">ESC</kbd>
        </div>
        <div className="max-h-[min(55vh,440px)] overflow-y-auto p-2">
          {results.length ? (
            <ul className="space-y-1">
              {results.map((result, index) => {
                const Icon = result.type === "Page" ? Settings2 : result.type === "Repository" ? GitFork : result.type === "Symbol" ? Code2 : Sparkles;
                return <li key={result.id}><button type="button" onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(result)} className={`flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors ${activeIndex === index ? "bg-[#f2f1ff]" : "hover:bg-[#f8f7fb]"}`}><span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${result.type === "Repository" ? "bg-[#f0eff7] text-[#5e5d73]" : "bg-[#efedff] text-[#3029c9]"}`}><Icon aria-hidden="true" className="h-4 w-4" /></span><span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium text-[#22222f]">{result.title}</span><span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.08em] text-[#88879b]">{result.type}</span></span><span className="mt-1 block truncate text-xs text-[#73738a]">{result.detail}</span></span></button></li>;
              })}
            </ul>
          ) : (
            <div className="px-6 py-12 text-center"><FileSearch aria-hidden="true" className="mx-auto h-6 w-6 text-[#8a89a1]" /><p className="mt-3 text-sm font-medium text-[#383847]">No matching results</p><p className="mt-1 text-xs text-[#77778c]">Try another repository name or branch.</p></div>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-[#eeedf4] px-4 py-2.5 text-[11px] text-[#7d7c91]"><span>Use ↑ ↓ to navigate, Enter to open</span><span className="inline-flex items-center gap-1"><Command aria-hidden="true" className="h-3 w-3" />K to search</span></div>
      </section>
    </div>
  );
}
