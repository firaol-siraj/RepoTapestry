"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FileCode2,
  GitBranch,
  History,
  Menu,
  RefreshCw,
  Search,
  Sparkles,
  X,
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
import { buildHighlightedCodeSegments } from "@/lib/search/syntax";
import { validateSafeRegexPattern } from "@/lib/search/safe-regex";
import { RequestRaceGuard } from "@/lib/search/request-guard";
import { parseCodeSearchResponse } from "@/lib/search/response";
import { createPreviewHighlighter } from "@/lib/search/preview-highlights";
import {
  formatPreviewErrorMessage,
  resolveSearchResultSelection,
} from "@/lib/search/selection";
import type {
  CodeSearchResponse,
  FilePreviewResponse,
  MatchRange,
  SearchFacetsResponse,
  SearchMatchItem,
  SearchResultGroup,
  SearchScope,
  SymbolReferencesResponse,
} from "@/lib/search/types";
import {
  STITCH_FIXTURE_FACETS,
  STITCH_FIXTURE_PREVIEW,
  STITCH_FIXTURE_REFERENCES,
  STITCH_FIXTURE_SEARCH,
} from "@/lib/search/fixture";

const SCOPE_TABS: ReadonlyArray<{ id: SearchScope; label: string; description: string }> = [
  { id: "all", label: "All", description: "Search code lines, symbol definitions, and file paths" },
  { id: "code", label: "Code", description: "Search file contents only" },
  { id: "symbols", label: "Symbols", description: "Search indexed symbol definitions only" },
  { id: "files", label: "Files", description: "Search file paths only" },
];

const FIXTURE_SEARCH_TIPS: ReadonlyArray<{ syntax: string; description: string; query: string }> = [
  {
    syntax: "verifyStripeSignature",
    description: "Plain text search across indexed files & symbols",
    query: "verifyStripeSignature",
  },
  {
    syntax: "lang:typescript verifyStripe",
    description: "Filter results by programming language",
    query: "lang:typescript verifyStripe",
  },
  {
    syntax: "repo:acme/checkout-gateway path:src/webhooks",
    description: "Scope search to a repository and path prefix",
    query: "repo:acme/checkout-gateway path:src/webhooks",
  },
  {
    syntax: "branch:release/v2 reconciliation",
    description: "Search within a specific Git branch",
    query: "branch:release/v2 reconciliation",
  },
];

export interface SearchRepoHint {
  readonly sampleSymbol?: string;
  readonly samplePath?: string;
  readonly sampleLang?: string;
}

function renderHighlightedSnippet(
  text: string,
  ranges: readonly MatchRange[],
  boldMatch = false,
  secondaryToken: string | null = null,
) {
  const segments = buildHighlightedCodeSegments(text, ranges, secondaryToken);
  return segments.map((segment, index) => {
    const classes: string[] = [];
    if (segment.syntaxClass) classes.push(segment.syntaxClass);
    if (segment.isMatch) {
      classes.push("code-match-highlight");
      if (boldMatch) classes.push("font-semibold");
    } else if (segment.isSecondaryMatch) {
      classes.push("rounded-[2px] bg-[#E0E0FF]/60 px-[1px] text-[#14131F]");
    }
    return (
      <span key={index} className={classes.length ? classes.join(" ") : undefined}>
        {segment.text}
      </span>
    );
  });
}

function getRecentSearchesKey(workspaceId: string | undefined): string {
  return `repotapestry:recent-searches:${workspaceId ?? "default"}`;
}

function readRecentSearches(workspaceId: string | undefined): string[] {
  try {
    const raw = window.localStorage.getItem(getRecentSearchesKey(workspaceId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").slice(0, 20)
      : [];
  } catch {
    return [];
  }
}

function writeRecentSearches(workspaceId: string | undefined, items: readonly string[]): void {
  try {
    window.localStorage.setItem(
      getRecentSearchesKey(workspaceId),
      JSON.stringify(items.slice(0, 20)),
    );
  } catch {
    // Ignore storage errors
  }
}

function FacetDropdown({
  label,
  options,
  selected,
  onToggle,
  onClear,
}: {
  label: string;
  options: readonly string[];
  selected: readonly string[];
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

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

  const filteredOptions = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return q ? options.filter((opt) => opt.toLowerCase().includes(q)) : options;
  }, [options, filterText]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((c) => !c)}
        className={`inline-flex items-center gap-1 rounded-[12px] border px-2 py-1 text-[12px] leading-[16px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
          selected.length
            ? "border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]"
            : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:border-[#C7CBF7] hover:text-[#14131F]"
        }`}
      >
        <span>{label}</span>
        {selected.length > 0 ? (
          <span className="rounded-full bg-[#2A2FC9] px-1.5 py-0 font-rt-mono text-[10px] text-white">
            {selected.length}
          </span>
        ) : null}
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={`Filter by ${label}`}
          className="absolute left-0 top-full z-40 mt-1.5 w-60 rounded-[12px] border border-[#E5E3EE] bg-white p-2 shadow-[0_14px_32px_-14px_rgba(20,19,31,0.22)]"
        >
          <div className="flex items-center gap-1.5 rounded-lg border border-[#E5E3EE] bg-[#F7F7FA] px-2 py-1">
            <Search aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={`Filter ${label.toLowerCase()}...`}
              className="min-w-0 flex-1 bg-transparent text-xs text-[#14131F] outline-none placeholder:text-[#5D5C70]/70"
            />
          </div>
          <div className="mt-1.5 max-h-48 overflow-y-auto">
            {filteredOptions.length ? (
              filteredOptions.map((option) => {
                const checked = selected.includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => onToggle(option)}
                    className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left font-rt-mono text-xs transition-colors ${
                      checked ? "bg-[#EEF0FF] text-[#2A2FC9]" : "text-[#14131F] hover:bg-[#F7F7FA]"
                    }`}
                  >
                    <span className="truncate">{option}</span>
                    {checked ? <span className="ml-2 text-[10px] font-semibold">✓</span> : null}
                  </button>
                );
              })
            ) : (
              <p className="px-2 py-3 text-center text-xs text-[#5D5C70]">No options match</p>
            )}
          </div>
          {selected.length > 0 ? (
            <div className="mt-1.5 border-t border-[#E5E3EE] pt-1.5">
              <button
                type="button"
                onClick={() => {
                  onClear();
                  setOpen(false);
                }}
                className="w-full rounded-md px-2 py-1 text-center text-xs font-medium text-[#2A2FC9] hover:bg-[#EEF0FF]"
              >
                Clear
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const EMPTY_SEARCH_RESPONSE: CodeSearchResponse = {
  query: "",
  tookMs: 0,
  totalMatches: 0,
  totalFiles: 0,
  partial: { repos: [] },
  groups: [],
  nextCursor: null,
};

export function CodeSearchDashboard({
  user,
  workspaces,
  workspaceName,
  workspaceId,
  fontClassName,
  initialQuery = "",
  initialScope = "all",
  initialRepos = [],
  initialLangs = [],
  initialPath = "",
  initialBranch = "",
  initialBranches = [],
  initialCaseSensitive = false,
  initialRegex = false,
  initialFile = "",
  initialFileRepo = "",
  initialLine = 1,
  initialFacets,
  repoHints = {},
  useFixture = false,
  aiEnabled = true,
  aiExcludedRepositories = [],
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  workspaceName: string;
  workspaceId?: string;
  fontClassName: string;
  initialQuery?: string;
  initialScope?: SearchScope;
  initialRepos?: readonly string[];
  initialLangs?: readonly string[];
  initialPath?: string;
  initialBranch?: string;
  initialBranches?: readonly string[];
  initialCaseSensitive?: boolean;
  initialRegex?: boolean;
  initialFile?: string;
  initialFileRepo?: string;
  initialLine?: number;
  initialFacets?: SearchFacetsResponse;
  repoHints?: Record<string, SearchRepoHint>;
  useFixture?: boolean;
  aiEnabled?: boolean;
  aiExcludedRepositories?: readonly string[];
}) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);

  const [query, setQueryValue] = useState(useFixture ? STITCH_FIXTURE_SEARCH.query : initialQuery);
  const [scope, setScope] = useState<SearchScope>(initialScope);
  const [caseSensitive, setCaseSensitive] = useState(initialCaseSensitive);
  const [regexMode, setRegexMode] = useState(initialRegex);
  const [selectedRepos, setSelectedRepos] = useState<string[]>([...initialRepos]);
  const [selectedLangs, setSelectedLangs] = useState<string[]>(
    useFixture ? ["TypeScript"] : [...initialLangs],
  );
  const [selectedBranches, setSelectedBranches] = useState<string[]>(
    initialBranches.length ? [...initialBranches] : initialBranch ? [initialBranch] : [],
  );
  const [pathFilter, setPathFilter] = useState(initialPath);
  const [pathPopoverOpen, setPathPopoverOpen] = useState(false);

  const [facets] = useState<SearchFacetsResponse>(
    useFixture
      ? STITCH_FIXTURE_FACETS
      : (initialFacets ?? { repositories: [], languages: [], branches: [] }),
  );
  const [storedSearchData, setSearchData] = useState<CodeSearchResponse>(
    useFixture ? STITCH_FIXTURE_SEARCH : EMPTY_SEARCH_RESPONSE,
  );
  const [storedPreviewData, setPreviewData] = useState<FilePreviewResponse | null>(
    useFixture ? STITCH_FIXTURE_PREVIEW : null,
  );
  const [referencesData, setReferencesData] = useState<SymbolReferencesResponse | null>(
    useFixture ? STITCH_FIXTURE_REFERENCES : null,
  );

  const [isSearching, setIsSearching] = useState(false);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [settledSearchKey, setSettledSearchKey] = useState<string | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [githubRevoked, setGithubRevoked] = useState(false);

  const [selectedFileKey, setSelectedFileKey] = useState<string>(() => {
    if (useFixture) {
      return `${STITCH_FIXTURE_SEARCH.groups[0]!.repo}:${STITCH_FIXTURE_SEARCH.groups[0]!.path}`;
    }
    if (initialFile && initialFileRepo) {
      return `${initialFileRepo}:${initialFile}`;
    }
    return "";
  });
  const [selectedLine, setSelectedLine] = useState<number>(
    useFixture ? STITCH_FIXTURE_SEARCH.groups[0]!.matches[0]!.line : initialLine,
  );
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [secondaryToken, setSecondaryToken] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [mobileShowPreview, setMobileShowPreview] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const preserveInitialSelectionRef = useRef(Boolean(initialFile));
  const initialFileKeyRef = useRef<string | null>(
    initialFile && initialFileRepo ? `${initialFileRepo}:${initialFile}` : null,
  );
  const initialLineRef = useRef<number>(initialLine);
  const initialQueryRef = useRef(initialQuery);
  const [searchGuard] = useState(() => new RequestRaceGuard());
  const [previewGuard] = useState(() => new RequestRaceGuard());

  const setQuery = useCallback((value: string) => {
    preserveInitialSelectionRef.current = false;
    setSelectedFileKey("");
    setSelectedLine(1);
    setQueryValue(value);
  }, []);

  useEffect(() => {
    if (useFixture) return;
    function restoreFromHistory() {
      const params = new URLSearchParams(window.location.search);
      if (window.location.pathname !== "/dashboard/search") return;
      const nextScope = params.get("scope");
      const repos = params.getAll("repo");
      const file = params.get("file") ?? "";
      const repo = params.get("fileRepo") ?? repos[0] ?? "";
      const line = Math.max(1, Number.parseInt(params.get("line") ?? "1", 10) || 1);
      setQueryValue(params.get("q") ?? "");
      setScope(nextScope === "code" || nextScope === "symbols" || nextScope === "files" ? nextScope : "all");
      setSelectedRepos(repos);
      setSelectedLangs(params.getAll("lang"));
      setSelectedBranches(params.getAll("branch"));
      setPathFilter(params.get("path") ?? "");
      setCaseSensitive(params.get("case") === "1" || params.get("case") === "true");
      setRegexMode(params.get("regex") === "1" || params.get("regex") === "true");
      initialFileKeyRef.current = file && repo ? `${repo}:${file}` : null;
      initialLineRef.current = line;
      initialQueryRef.current = params.get("q") ?? "";
      preserveInitialSelectionRef.current = Boolean(initialFileKeyRef.current);
      setSelectedFileKey(initialFileKeyRef.current ?? "");
      setSelectedLine(line);
      setHistoryRevision((revision) => revision + 1);
    }
    window.addEventListener("popstate", restoreFromHistory);
    return () => window.removeEventListener("popstate", restoreFromHistory);
  }, [useFixture]);

  useEffect(() => {
    return () => {
      // Effects can be replayed with the same state in React Strict Mode.
      // Invalidate requests without permanently disposing the guards.
      searchGuard.abortCurrent();
      previewGuard.abortCurrent();
    };
  }, [previewGuard, searchGuard]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setRecentSearches(readRecentSearches(workspaceId));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [workspaceId]);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 2400);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  const regexError = useMemo(() => {
    if (!regexMode || !query.trim()) return null;
    return validateSafeRegexPattern(query);
  }, [regexMode, query]);
  const highlightPreview = useMemo(
    () => createPreviewHighlighter(query, caseSensitive, regexMode),
    [query, caseSensitive, regexMode],
  );

  const hasActiveQuery =
    query.trim().length > 0 ||
    selectedRepos.length > 0 ||
    selectedLangs.length > 0 ||
    selectedBranches.length > 0 ||
    pathFilter.trim().length > 0;

  const searchKey = JSON.stringify([
    workspaceId, query, scope, selectedRepos, selectedLangs, selectedBranches,
    pathFilter, caseSensitive, regexMode, historyRevision,
  ]);
  const searchData = useFixture || settledSearchKey === searchKey
    ? storedSearchData
    : EMPTY_SEARCH_RESPONSE;
  const searchPending = !useFixture && hasActiveQuery && !regexError &&
    (isSearching || settledSearchKey !== searchKey);
  const currentSearchError = settledSearchKey === searchKey ? searchError : null;
  const previewData = useFixture || settledSearchKey === searchKey ? storedPreviewData : null;

  const loadPreview = useCallback(
    async (group: SearchResultGroup | { repo: string; path: string; commit: null }, line: number) => {
      if (useFixture) {
        if (!("matches" in group)) return;
        if (group.path === STITCH_FIXTURE_PREVIEW.path) {
          setPreviewData(STITCH_FIXTURE_PREVIEW);
        } else {
          setPreviewData({
            repositoryId: group.repositoryId,
            repo: group.repo,
            path: group.path,
            branch: group.branch,
            commit: group.commit,
            language: group.language,
            totalLines: Math.max(line + 10, 40),
            startLine: Math.max(1, line - 4),
            endLine: line + 4,
            matchedLines: group.matches.map((m) => m.line),
            symbols: [],
            lines: group.matches.map((m) => ({
              n: m.line,
              text: m.snippet.replace(/…$/, ""),
            })),
          });
        }
        return;
      }

      const { requestId, signal } = previewGuard.begin();
      setIsPreviewLoading(true);
      setPreviewError(null);

      try {
        const params = new URLSearchParams({
          repo: group.repo,
          path: group.path,
          line: String(line),
        });
        if (group.commit ?? selectedBranches[0]) params.set("ref", (group.commit ?? selectedBranches[0])!);
        if (query.trim()) params.set("q", query.trim());
        if (caseSensitive) params.set("caseSensitive", "true");
        if (regexMode) params.set("regex", "true");

        const res = await fetch(`/api/files/preview?${params.toString()}`, {
          signal,
        });
        if (!previewGuard.isLatest(requestId)) return;
        if (!res.ok) {
          let apiMessage: string | null = null;
          try {
            const errPayload = (await res.json()) as { error?: { message?: string } };
            apiMessage = errPayload?.error?.message ?? null;
          } catch {
            // ignore non-JSON error body
          }
          if (!previewGuard.isLatest(requestId)) return;
          setPreviewData(null);
          setReferencesData(null);
          setPreviewError(formatPreviewErrorMessage(res.status, apiMessage));
          return;
        }
        const preview = (await res.json()) as FilePreviewResponse;
        if (!previewGuard.isLatest(requestId)) return;
        setPreviewData(preview);
        setPreviewError(null);

        const firstSym = preview.symbols[0];
        if (firstSym) {
          const refParams = new URLSearchParams({
            repo: group.repo,
            symbol: firstSym.name,
            filePath: preview.path,
          });
          if (preview.commit ?? group.commit) {
            refParams.set("ref", (preview.commit ?? group.commit)!);
          }
          const refRes = await fetch(
            `/api/symbols/references?${refParams.toString()}`,
            { signal },
          );
          if (!previewGuard.isLatest(requestId)) return;
          if (refRes.ok) {
            const refPayload = (await refRes.json()) as {
              references: SymbolReferencesResponse | null;
            };
            if (previewGuard.isLatest(requestId)) {
              setReferencesData(refPayload.references);
            }
          } else {
            setReferencesData(null);
          }
        } else {
          setReferencesData(null);
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (previewGuard.isLatest(requestId)) {
          setPreviewData(null);
          setReferencesData(null);
          setPreviewError("Network error while loading file preview. Try again.");
        }
      } finally {
        if (previewGuard.isLatest(requestId)) {
          setIsPreviewLoading(false);
        }
      }
    },
    [caseSensitive, previewGuard, query, regexMode, selectedBranches, useFixture],
  );

  const selectResult = useCallback(
    (group: SearchResultGroup, line: number) => {
      const key = `${group.repo}:${group.path}`;
      setSelectedFileKey(key);
      setSelectedLine(line);
      setMobileShowPreview(true);
      void loadPreview(group, line);
    },
    [loadPreview],
  );

  // Sync URL + execute real debounced search when not in fixture mode
  useEffect(() => {
    if (useFixture) return;

    const urlParams = new URLSearchParams();
    if (workspaceId) urlParams.set("workspace", workspaceId);
    if (query.trim()) urlParams.set("q", query.trim());
    if (scope !== "all") urlParams.set("scope", scope);
    for (const r of selectedRepos) urlParams.append("repo", r);
    for (const l of selectedLangs) urlParams.append("lang", l);
    if (pathFilter.trim()) urlParams.set("path", pathFilter.trim());
    for (const b of selectedBranches) urlParams.append("branch", b);
    if (caseSensitive) urlParams.set("case", "1");
    if (regexMode) urlParams.set("regex", "1");
    if (selectedFileKey.includes(":")) {
      const separator = selectedFileKey.indexOf(":");
      const fileRepo = selectedFileKey.slice(0, separator);
      const filePath = selectedFileKey.slice(separator + 1);
      if (filePath) urlParams.set("file", filePath);
      if (fileRepo && fileRepo !== selectedRepos[0]) urlParams.set("fileRepo", fileRepo);
      if (selectedLine > 1) urlParams.set("line", String(selectedLine));
    }
    const nextUrl = `/dashboard/search${urlParams.toString() ? `?${urlParams.toString()}` : ""}`;
    window.history.replaceState(null, "", nextUrl);
  }, [
    caseSensitive,
    pathFilter,
    query,
    regexMode,
    scope,
    selectedBranches,
    selectedFileKey,
    selectedLangs,
    selectedLine,
    selectedRepos,
    useFixture,
    workspaceId,
  ]);

  const executeSearch = useCallback(
    async (cursor?: string) => {
      if (useFixture) return;
      if (regexError) {
        searchGuard.abortCurrent();
        setIsSearching(false);
        return;
      }
      if (!hasActiveQuery) {
        searchGuard.abortCurrent();
        previewGuard.abortCurrent();
        setIsSearching(false);
        setIsPreviewLoading(false);
        setSearchData(EMPTY_SEARCH_RESPONSE);
        setPreviewData(null);
        setReferencesData(null);
        return;
      }

      const { requestId, signal } = searchGuard.begin();
      setIsSearching(true);
      setSearchError(null);
      setGithubRevoked(false);

      try {
        const params = new URLSearchParams();
        if (workspaceId) params.set("workspace", workspaceId);
        params.set("q", query);
        params.set("scope", scope);
        for (const r of selectedRepos) params.append("repo", r);
        for (const l of selectedLangs) params.append("lang", l);
        if (pathFilter.trim()) params.set("path", pathFilter.trim());
        for (const b of selectedBranches) params.append("branch", b);
        if (caseSensitive) params.set("caseSensitive", "true");
        if (regexMode) params.set("regex", "true");
        if (cursor) params.set("cursor", cursor);

        const res = await fetch(`/api/search?${params.toString()}`, {
          signal,
        });
        if (!searchGuard.isLatest(requestId)) return;
        const payload = await res.json();
        if (!searchGuard.isLatest(requestId)) return;

        if (!res.ok) {
          setSettledSearchKey(searchKey);
          setSearchData(EMPTY_SEARCH_RESPONSE);
          previewGuard.abortCurrent();
          setPreviewData(null);
          setReferencesData(null);
          setIsPreviewLoading(false);
          if (res.status === 401 && /github access revoked/i.test(payload?.error?.message ?? "")) {
            setGithubRevoked(true);
            setSearchError("GitHub access revoked, reconnect");
          } else {
            setSearchError(payload?.error?.message ?? "Unable to execute search.");
          }
          return;
        }

        const data = parseCodeSearchResponse(payload);
        if (data.githubAccessRevoked && data.groups.length === 0) {
          setGithubRevoked(true);
        }

        if (cursor) {
          setSearchData((prev) => ({
            ...data,
            groups: [...prev.groups, ...data.groups],
          }));
        } else {
          setSearchData(data);
          setSettledSearchKey(searchKey);
          const preserveKey = preserveInitialSelectionRef.current && query === initialQueryRef.current
            ? initialFileKeyRef.current
            : null;
          preserveInitialSelectionRef.current = false;
          const target = resolveSearchResultSelection(
            data.groups,
            preserveKey,
            initialLineRef.current,
          );
          const linkedFileRepo = preserveKey?.slice(0, preserveKey.indexOf(":"));
          const linkedRepoInWorkspace = facets.repositories.some(
            (repo) => repo.fullName.toLowerCase() === linkedFileRepo?.toLowerCase(),
          );
          const linkedFileMissing = preserveKey && linkedRepoInWorkspace && !data.groups.some(
            (group) => `${group.repo}:${group.path}`.toLowerCase() === preserveKey.toLowerCase(),
          );
          if (linkedFileMissing) {
            const separator = preserveKey.indexOf(":");
            setSelectedFileKey(preserveKey);
            setSelectedLine(initialLineRef.current);
            void loadPreview({
              repo: preserveKey.slice(0, separator), path: preserveKey.slice(separator + 1), commit: null,
            }, initialLineRef.current);
          } else if (target) {
            setSelectedFileKey(target.key);
            setSelectedLine(target.line);
            void loadPreview(target.group, target.line);
          } else {
            previewGuard.abortCurrent();
            setIsPreviewLoading(false);
            setPreviewError(null);
            setPreviewData(null);
            setReferencesData(null);
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (searchGuard.isLatest(requestId)) {
          setSettledSearchKey(searchKey);
          setSearchData(EMPTY_SEARCH_RESPONSE);
          setSearchError(error instanceof Error && error.message === "Invalid search response"
            ? "The search service returned an invalid response. Try again."
            : "Network error while searching. Try again.");
        }
      } finally {
        if (searchGuard.isLatest(requestId)) {
          setIsSearching(false);
        }
      }
    },
    [
      caseSensitive,
      facets.repositories,
      hasActiveQuery,
      loadPreview,
      pathFilter,
      previewGuard,
      query,
      regexError,
      regexMode,
      scope,
      searchGuard,
      searchKey,
      selectedBranches,
      selectedLangs,
      selectedRepos,
      useFixture,
      workspaceId,
    ],
  );

  useEffect(() => {
    if (useFixture) return;
    const timer = window.setTimeout(() => {
      setSettledSearchKey(null);
      setSearchError(null);
      setPreviewData(null);
      setReferencesData(null);
      setPreviewError(null);
      setIsPreviewLoading(false);
      void executeSearch();
    }, 150);
    return () => {
      window.clearTimeout(timer);
      searchGuard.abortCurrent();
      previewGuard.abortCurrent();
    };
  }, [executeSearch, previewGuard, searchGuard, useFixture]);

  const flatMatches = useMemo(() => {
    const items: Array<{ groupKey: string; group: SearchResultGroup; match: SearchMatchItem }> = [];
    for (const group of searchData.groups) {
      const groupKey = `${group.repo}:${group.path}`;
      if (collapsedGroups[groupKey]) continue;
      for (const match of group.matches) {
        items.push({ groupKey, group, match });
      }
    }
    return items;
  }, [searchData.groups, collapsedGroups]);

  const activeGroup = useMemo(
    () =>
      searchData.groups.find((g) => `${g.repo}:${g.path}` === selectedFileKey) ??
      searchData.groups[0] ??
      null,
    [searchData.groups, selectedFileKey],
  );

  useEffect(() => {
    const container = previewContainerRef.current;
    if (!container || !previewData) return;
    const target = container.querySelector<HTMLElement>(`[data-line="${selectedLine}"]`);
    if (target) {
      const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ block: "center", behavior: prefersReduced ? "auto" : "smooth" });
    }
  }, [selectedLine, previewData]);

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
        if (referencesOpen) {
          setReferencesOpen(false);
          return;
        }
        if (historyOpen) {
          setHistoryOpen(false);
          return;
        }
        if (target === searchInputRef.current) {
          if (query) {
            setQuery("");
          } else {
            searchInputRef.current?.blur();
          }
          return;
        }
        setMobileSidebarOpen(false);
        return;
      }

      if (isTyping) return;

      if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (event.key === "ArrowDown" && flatMatches.length > 0) {
        event.preventDefault();
        const idx = flatMatches.findIndex(
          (item) => item.groupKey === selectedFileKey && item.match.line === selectedLine,
        );
        const next = flatMatches[(idx + 1) % flatMatches.length]!;
        selectResult(next.group, next.match.line);
        return;
      }

      if (event.key === "ArrowUp" && flatMatches.length > 0) {
        event.preventDefault();
        const idx = flatMatches.findIndex(
          (item) => item.groupKey === selectedFileKey && item.match.line === selectedLine,
        );
        const prev = flatMatches[(idx - 1 + flatMatches.length) % flatMatches.length]!;
        selectResult(prev.group, prev.match.line);
        return;
      }

      if (event.key === "]" && searchData.groups.length > 0) {
        event.preventDefault();
        const gIdx = searchData.groups.findIndex((g) => `${g.repo}:${g.path}` === selectedFileKey);
        const nextGroup = searchData.groups[(gIdx + 1) % searchData.groups.length]!;
        selectResult(nextGroup, nextGroup.matches[0]?.line ?? 1);
        return;
      }

      if (event.key === "[" && searchData.groups.length > 0) {
        event.preventDefault();
        const gIdx = searchData.groups.findIndex((g) => `${g.repo}:${g.path}` === selectedFileKey);
        const prevGroup =
          searchData.groups[(gIdx - 1 + searchData.groups.length) % searchData.groups.length]!;
        selectResult(prevGroup, prevGroup.matches[0]?.line ?? 1);
        return;
      }

      if (event.key === "n" && previewData && previewData.matchedLines.length > 0) {
        event.preventDefault();
        const idx = previewData.matchedLines.indexOf(selectedLine);
        const nextLine = previewData.matchedLines[(idx + 1) % previewData.matchedLines.length]!;
        setSelectedLine(nextLine);
        return;
      }

      if (event.key === "p" && previewData && previewData.matchedLines.length > 0) {
        event.preventDefault();
        const idx = previewData.matchedLines.indexOf(selectedLine);
        const prevLine =
          previewData.matchedLines[
            (idx - 1 + previewData.matchedLines.length) % previewData.matchedLines.length
          ]!;
        setSelectedLine(prevLine);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    flatMatches,
    historyOpen,
    previewData,
    query,
    referencesOpen,
    searchData.groups,
    selectResult,
    setQuery,
    selectedFileKey,
    selectedLine,
  ]);

  function recordAndRunQuery(nextQuery: string) {
    if (nextQuery !== query) setQuery(nextQuery);
    const trimmed = nextQuery.trim();
    if (!trimmed) return;
    const updated = [trimmed, ...recentSearches.filter((item) => item !== trimmed)].slice(0, 20);
    setRecentSearches(updated);
    writeRecentSearches(workspaceId, updated);
    if (useFixture) {
      setSearchData(STITCH_FIXTURE_SEARCH);
    }
  }

  function toggleFacet(
    list: readonly string[],
    setter: (next: string[]) => void,
    value: string,
  ) {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  }

  const sidebarRepos = facets.repositories.map((repo) => ({
    id: repo.id,
    fullName: repo.fullName,
  }));
  const selectedSidebarRepo =
    sidebarRepos.find((r) => r.fullName === activeGroup?.repo) ??
    (selectedRepos.length === 1
      ? sidebarRepos.find((r) => r.fullName.toLowerCase() === selectedRepos[0]!.toLowerCase())
      : undefined) ??
    sidebarRepos[0] ??
    null;

  const activeFacetRepo =
    facets.repositories.find((r) => r.fullName === selectedSidebarRepo?.fullName) ??
    facets.repositories[0] ??
    null;
  const activeHint = activeFacetRepo ? repoHints[activeFacetRepo.id] : undefined;
  const sampleTerm = activeHint?.sampleSymbol ?? "export";
  const sampleLang = activeHint?.sampleLang ?? facets.languages[0] ?? "typescript";
  const samplePath = activeHint?.samplePath ?? "src";
  const sampleBranch = activeFacetRepo?.defaultBranch ?? facets.branches[0] ?? "main";

  const searchTips = useMemo(() => {
    if (useFixture) return FIXTURE_SEARCH_TIPS;
    return [
      {
        syntax: sampleTerm,
        description: activeFacetRepo
          ? `Plain text search across ${activeFacetRepo.fullName}`
          : "Plain text search across indexed files & symbols",
        query: sampleTerm,
      },
      {
        syntax: `lang:${sampleLang} ${sampleTerm}`,
        description: "Filter results by programming language",
        query: `lang:${sampleLang} ${sampleTerm}`,
      },
      activeFacetRepo
        ? {
            syntax: `repo:${activeFacetRepo.fullName} path:${samplePath}`,
            description: "Scope search to a repository and path prefix",
            query: `repo:${activeFacetRepo.fullName} path:${samplePath}`,
          }
        : {
            syntax: `path:${samplePath}`,
            description: "Scope search to a file or directory path prefix",
            query: `path:${samplePath}`,
          },
      {
        syntax: `branch:${sampleBranch} ${sampleTerm}`,
        description: "Search within a specific Git branch",
        query: `branch:${sampleBranch} ${sampleTerm}`,
      },
    ];
  }, [useFixture, sampleTerm, sampleLang, samplePath, sampleBranch, activeFacetRepo]);

  const searchPlaceholder = useFixture
    ? "Search code, symbols, files... (e.g. lang:typescript verifyStripeSignature)"
    : activeFacetRepo
      ? `Search ${activeFacetRepo.fullName}... (e.g. lang:${sampleLang} ${sampleTerm})`
      : "Search code, symbols, files...";

  const searchDialogRepos: DashboardSearchRepository[] = facets.repositories.map((repo) => ({
    id: repo.id,
    owner: repo.fullName.split("/")[0] ?? "",
    name: repo.fullName.split("/")[1] ?? repo.fullName,
    fullName: repo.fullName,
    branch: repo.defaultBranch,
    commit: null,
    files: null,
  }));

  function handleDialogChoose(selection: DashboardSearchSelection) {
    const repo = facets.repositories.find((r) => r.id === selection.repositoryId);
    if (repo) {
      setSelectedRepos([repo.fullName]);
    }
    if (selection.question) {
      recordAndRunQuery(selection.question);
    }
    setGlobalSearchOpen(false);
  }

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

  const primarySymbol = previewData?.symbols[0] ?? null;
  const openFileHref = previewData
    ? previewData.commit
      ? `https://github.com/${previewData.repo}/blob/${previewData.commit}/${previewData.path}#L${selectedLine}`
      : `https://github.com/${previewData.repo}/blob/${previewData.branch}/${previewData.path}#L${selectedLine}`
    : "#";

  const askHref = previewData
    ? `/dashboard/investigations?workspace=${encodeURIComponent(workspaceId ?? "")}&repo=${encodeURIComponent(previewData.repo)}&q=${encodeURIComponent(`Explain ${previewData.path}:${selectedLine} in ${previewData.repo}.`)}`
    : "/dashboard/investigations";
  const selectedRepositoryAiExcluded = Boolean(previewData && aiExcludedRepositories.some((name) => name.toLowerCase() === previewData.repo.toLowerCase()));

  const partialNames = searchData.partial.repos.map((r) => r.repo).join(", ");
  const hasNeedsRefreshOnly =
    searchData.partial.repos.length > 0 &&
    searchData.partial.repos.every((r) => r.status === "NEEDS_REFRESH");

  return (
    <div
      className={`dashboard-page flex min-h-screen bg-[#F7F7FA] text-[#14131F] lg:h-screen lg:overflow-hidden ${fontClassName}`}
    >
      <DashboardSidebar
        user={user}
        repositories={sidebarRepos}
        selectedRepository={selectedSidebarRepo}
        workspaces={workspaces}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={workspaceId ? `/workspaces/${workspaceId}` : "/workspaces"}
        activeItem="search"
        workspaceName={workspaceName}
        workspaceId={workspaceId}
        isDemoWorkspace={false}
        evolutionHref={`/dashboard/evolution?workspace=${encodeURIComponent(workspaceId ?? "")}${selectedSidebarRepo ? `&repo=${encodeURIComponent(selectedSidebarRepo.id)}` : ""}`}
        onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(repo) => setSelectedRepos([repo.fullName])}
      />

      <div
        className={`flex min-w-0 flex-1 flex-col transition-[padding] duration-200 lg:h-screen lg:overflow-hidden ${
          sidebarCollapsed ? "lg:pl-[76px]" : "lg:pl-[300px]"
        }`}
      >
        <DashboardHeader
          user={user}
          workspaceName={workspaceName}
          pageTitle="Code search"
          onOpenSearch={() => setGlobalSearchOpen(true)}
          mobileMenuButton={mobileMenuButton}
          compactSearch
        />

        <main className="mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col gap-2 px-4 py-4 sm:px-6 lg:overflow-hidden lg:px-8">
          {/* Search header & filters toolbar */}
          <section className="flex shrink-0 flex-col gap-2" aria-label="Search controls">
            <div
              className={`dash-card relative flex items-center gap-2 px-4 py-2 transition-[border-color,box-shadow] ${
                regexError
                  ? "border-[#DC2626] shadow-[0_0_0_2px_rgba(220,38,38,0.15)]"
                  : "focus-within:border-[#2226CA] focus-within:shadow-[0_0_0_2px_rgba(34,38,202,0.15)]"
              }`}
            >
              <Search aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-[#2A2FC9]" />
              <label htmlFor="code-search-input" className="sr-only">
                Search code, symbols, and file paths
              </label>
              <input
                id="code-search-input"
                ref={searchInputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    recordAndRunQuery(query);
                  }
                }}
                placeholder={searchPlaceholder}
                className="w-full min-w-0 border-0 bg-transparent p-0 font-rt-mono text-[12px] leading-[18px] font-normal text-[#14131F] outline-none placeholder:text-[#5D5C70]/70"
              />
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-pressed={caseSensitive}
                  aria-label="Match case"
                  title="Match case (Aa)"
                  onClick={() => setCaseSensitive((c) => !c)}
                  className={`rounded-[6px] border p-1 font-rt-mono text-[12px] leading-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                    caseSensitive
                      ? "search-toggle-active"
                      : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:text-[#14131F]"
                  }`}
                >
                  Aa
                </button>
                <button
                  type="button"
                  aria-pressed={regexMode}
                  aria-label="Use regular expression"
                  title="Regular expression (.*)"
                  onClick={() => setRegexMode((c) => !c)}
                  className={`rounded-[6px] border p-1 font-rt-mono text-[12px] leading-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                    regexMode
                      ? "search-toggle-active"
                      : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:text-[#14131F]"
                  }`}
                >
                  .*
                </button>

                <div className="relative">
                  <button
                    type="button"
                    aria-label="Recent searches"
                    aria-expanded={historyOpen}
                    onClick={() => setHistoryOpen((c) => !c)}
                    className="flex h-7 w-7 items-center justify-center rounded-[6px] text-[#5D5C70] transition-colors hover:bg-[#F7F7FA] hover:text-[#14131F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
                  >
                    <History aria-hidden="true" className="h-[13px] w-[13px]" />
                  </button>
                  {historyOpen ? (
                    <div
                      role="menu"
                      aria-label="Recent searches"
                      className="absolute right-0 top-full z-40 mt-2 w-72 rounded-[12px] border border-[#E5E3EE] bg-white p-2 shadow-[0_14px_32px_-14px_rgba(20,19,31,0.22)]"
                    >
                      <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
                        Recent searches
                      </p>
                      {recentSearches.length ? (
                        <ul className="mt-1 max-h-56 space-y-0.5 overflow-y-auto">
                          {recentSearches.map((item) => (
                            <li key={item} className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  recordAndRunQuery(item);
                                  setHistoryOpen(false);
                                }}
                                className="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left font-rt-mono text-xs text-[#14131F] hover:bg-[#F7F7FA]"
                              >
                                {item}
                              </button>
                              <button
                                type="button"
                                aria-label={`Remove ${item}`}
                                onClick={() => {
                                  const next = recentSearches.filter((r) => r !== item);
                                  setRecentSearches(next);
                                  writeRecentSearches(workspaceId, next);
                                }}
                                className="rounded p-1 text-[#5D5C70] hover:bg-[#F7F7FA] hover:text-[#14131F]"
                              >
                                <X aria-hidden="true" className="h-3 w-3" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="px-2 py-4 text-center text-xs text-[#5D5C70]">
                          No recent searches in this workspace.
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>

                {query ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="flex h-7 w-7 items-center justify-center rounded-[6px] text-[#5D5C70] transition-colors hover:bg-[#F7F7FA] hover:text-[#14131F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
                  >
                    <X aria-hidden="true" className="h-[13px] w-[13px]" />
                  </button>
                ) : null}

                <kbd className="hidden rounded-[4px] border border-[#E5E3EE] bg-[#F7F7FA] px-1.5 py-0.5 font-rt-mono text-[12px] text-[#5D5C70] sm:inline-block">
                  /
                </kbd>
              </div>
              {searchPending ? (
                <div
                  aria-hidden="true"
                  className="absolute inset-x-3 bottom-0 h-[2px] overflow-hidden rounded-full bg-[#EEF0FF]"
                >
                  <div className="dashboard-progress-fill h-full w-full bg-[#2A2FC9]" />
                </div>
              ) : null}
            </div>

            {regexError ? (
              <p role="alert" className="px-1 text-xs text-[#DC2626]">
                {regexError}
              </p>
            ) : null}

            {/* Filters row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div
                  role="tablist"
                  aria-label="Search scope"
                  className="flex items-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-[#EFECF9] p-1"
                >
                  {SCOPE_TABS.map((tab) => {
                    const active = scope === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        title={tab.description}
                        onClick={() => setScope(tab.id)}
                        className={`rounded-[6px] px-2 py-1 text-[12px] leading-[16px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                          active
                            ? "bg-white text-[#14131F] shadow-[0_1px_2px_rgba(20,19,31,0.06)]"
                            : "text-[#5D5C70] hover:text-[#14131F]"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <FacetDropdown
                    label="Repository"
                    options={facets.repositories.map((r) => r.fullName)}
                    selected={selectedRepos}
                    onToggle={(v) => toggleFacet(selectedRepos, setSelectedRepos, v)}
                    onClear={() => setSelectedRepos([])}
                  />
                  <FacetDropdown
                    label="Language"
                    options={facets.languages}
                    selected={selectedLangs}
                    onToggle={(v) => toggleFacet(selectedLangs, setSelectedLangs, v)}
                    onClear={() => setSelectedLangs([])}
                  />
                  <div className="relative">
                    <button
                      type="button"
                      aria-expanded={pathPopoverOpen}
                      onClick={() => setPathPopoverOpen((c) => !c)}
                      className={`inline-flex items-center gap-1 rounded-[12px] border px-2 py-1 text-[12px] leading-[16px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9] ${
                        pathFilter
                          ? "border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]"
                          : "border-[#E5E3EE] bg-white text-[#5D5C70] hover:border-[#C7CBF7] hover:text-[#14131F]"
                      }`}
                    >
                      <span>Path</span>
                      <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    {pathPopoverOpen ? (
                      <div className="absolute left-0 top-full z-40 mt-1.5 w-60 rounded-[12px] border border-[#E5E3EE] bg-white p-2 shadow-[0_14px_32px_-14px_rgba(20,19,31,0.22)]">
                        <input
                          value={pathFilter}
                          onChange={(e) => setPathFilter(e.target.value)}
                          placeholder="e.g. src/webhooks"
                          className="w-full rounded-lg border border-[#E5E3EE] bg-[#F7F7FA] px-2.5 py-1.5 font-rt-mono text-xs text-[#14131F] outline-none focus:border-[#2A2FC9]"
                        />
                      </div>
                    ) : null}
                  </div>
                  <FacetDropdown
                    label="Branch"
                    options={facets.branches}
                    selected={selectedBranches}
                    onToggle={(v) => toggleFacet(selectedBranches, setSelectedBranches, v)}
                    onClear={() => setSelectedBranches([])}
                  />
                </div>
              </div>

              {/* Active filter chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedLangs.map((lang) => (
                  <button
                    key={`lang-${lang}`}
                    type="button"
                    onClick={() => setSelectedLangs(selectedLangs.filter((l) => l !== lang))}
                    className="dash-badge-indigo inline-flex items-center gap-1 rounded-full px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium transition-opacity duration-150 hover:opacity-85"
                  >
                    <span>lang:{lang}</span>
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                ))}
                {selectedRepos.map((repo) => (
                  <button
                    key={`repo-${repo}`}
                    type="button"
                    onClick={() => setSelectedRepos(selectedRepos.filter((r) => r !== repo))}
                    className="dash-badge-indigo inline-flex items-center gap-1 rounded-full px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium transition-opacity duration-150 hover:opacity-85"
                  >
                    <span>repo:{repo}</span>
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                ))}
                {selectedBranches.map((branch) => (
                  <button
                    key={`branch-${branch}`}
                    type="button"
                    onClick={() =>
                      setSelectedBranches(selectedBranches.filter((b) => b !== branch))
                    }
                    className="dash-badge-indigo inline-flex items-center gap-1 rounded-full px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium transition-opacity duration-150 hover:opacity-85"
                  >
                    <span>branch:{branch}</span>
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                ))}
                {pathFilter ? (
                  <button
                    type="button"
                    onClick={() => setPathFilter("")}
                    className="dash-badge-indigo inline-flex items-center gap-1 rounded-full px-2 py-1 font-rt-mono text-[12px] leading-[16px] font-medium transition-opacity duration-150 hover:opacity-85"
                  >
                    <span>path:{pathFilter}</span>
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                ) : null}
              </div>
            </div>
          </section>

          {/* Partial indexing banner */}
          {!bannerDismissed && searchData.partial.repos.length > 0 ? (
            <div
              id="partial-index-banner"
              role="status"
              className="dash-badge-amber flex shrink-0 items-center justify-between gap-2 rounded-[12px] px-4 py-1 text-[13px] leading-[18px]"
            >
              <p className="flex min-w-0 items-center gap-2">
                <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
                <span className="truncate">
                  <span className="font-rt-mono">{partialNames}</span>{" "}
                  {hasNeedsRefreshOnly
                    ? "index needs refresh. Re-index to include full-text code matches."
                    : "is still indexing. Results may be incomplete."}
                </span>
              </p>
              <button
                type="button"
                onClick={() => setBannerDismissed(true)}
                className="shrink-0 text-[12px] leading-[16px] font-medium text-[#92400E] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97706]"
              >
                Dismiss
              </button>
            </div>
          ) : null}

          {/* Error / GitHub access revoked state */}
          {currentSearchError ? (
            <div
              role="alert"
              className="dash-card flex items-center justify-between gap-3 border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]"
            >
              <div className="flex items-center gap-2">
                <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span>{currentSearchError}</span>
              </div>
              {githubRevoked ? (
                <Link
                  href="/dashboard#workspace-settings"
                  className="rounded-[12px] bg-[#2A2FC9] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2226CA]"
                >
                  Reconnect GitHub
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => void executeSearch()}
                  className="inline-flex items-center gap-1 rounded-[12px] border border-[#FECACA] bg-white px-3 py-1 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                >
                  <RefreshCw aria-hidden="true" className="h-3 w-3" />
                  Retry
                </button>
              )}
            </div>
          ) : null}

          {/* Initial / empty state vs Two-pane results */}
          {!hasActiveQuery ? (
            <section
              id="initial-search-state"
              className="grid grid-cols-1 gap-4 pt-2 md:grid-cols-2"
              aria-label="Search suggestions"
            >
              <div className="dash-card flex flex-col gap-2 p-4">
                <h2 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                  Recent searches
                </h2>
                {recentSearches.length ? (
                  <ul className="space-y-1">
                    {recentSearches.slice(0, 6).map((item) => (
                      <li key={item}>
                        <button
                          type="button"
                          onClick={() => recordAndRunQuery(item)}
                          className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1 text-left font-rt-mono text-xs text-[#14131F] transition-colors hover:bg-[#F7F7FA]"
                        >
                          <History aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
                          <span className="truncate">{item}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="py-2 text-[13px] leading-[18px] text-[#5D5C70]">
                    Your recent searches in {workspaceName} will appear here.
                  </p>
                )}
              </div>

              <div className="dash-card flex flex-col gap-2 p-4">
                <h2 className="text-[12px] leading-[16px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
                  Search tips
                </h2>
                <ul className="space-y-1">
                  {searchTips.map((tip) => (
                    <li key={tip.syntax}>
                      <button
                        type="button"
                        onClick={() => recordAndRunQuery(tip.query)}
                        className="flex w-full flex-col rounded-[6px] px-2 py-1 text-left transition-colors hover:bg-[#F7F7FA]"
                      >
                        <code className="font-rt-mono text-xs font-medium text-[#2A2FC9]">
                          {tip.syntax}
                        </code>
                        <span className="text-[12px] leading-[16px] text-[#5D5C70]">
                          {tip.description}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ) : searchPending && searchData.groups.length === 0 ? (
            <div role="status" className="dash-card flex items-center justify-center px-6 py-16 text-sm text-[#5D5C70]">
              Searching…
            </div>
          ) : regexError || currentSearchError ? null : searchData.groups.length === 0 ? (
            <div className="dash-card flex flex-col items-center justify-center px-6 py-16 text-center">
              <Search aria-hidden="true" className="h-6 w-6 text-[#5D5C70]" />
              <p className="mt-3 text-sm font-semibold text-[#14131F]">
                No matches for &ldquo;{query.trim() || "your filters"}&rdquo;
              </p>
              <p className="mt-1 max-w-md text-xs leading-5 text-[#5D5C70]">
                Try loosening repository, language, or path filters, or check that your repositories have been indexed.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedRepos([]);
                  setSelectedLangs([]);
                  setSelectedBranches([]);
                  setPathFilter("");
                }}
                className="mt-4 rounded-[12px] border border-[#E5E3EE] bg-white px-3 py-1.5 text-xs font-medium text-[#14131F] hover:bg-[#F7F7FA]"
              >
                Reset search &amp; filters
              </button>
            </div>
          ) : (
            <div
              id="search-results-workspace"
              className={`grid min-h-0 flex-1 grid-cols-1 gap-4 transition-opacity duration-150 lg:grid-cols-[45fr_55fr] ${
                isSearching ? "opacity-60" : "opacity-100"
              }`}
            >
              {/* Left pane: grouped results (45%) */}
              <section
                className={`flex min-h-0 min-w-0 flex-col gap-2 lg:h-full ${
                  mobileShowPreview ? "hidden lg:flex" : "flex"
                }`}
                aria-label="Search results"
              >
                <div
                  aria-live="polite"
                  className="flex flex-wrap items-center justify-between gap-2 px-1 text-[13px] leading-[18px] text-[#5D5C70]"
                >
                  <span>
                    <span className="font-rt-mono">{searchData.totalMatches}</span> matches across{" "}
                    <span className="font-rt-mono">{searchData.totalFiles}</span> files ·{" "}
                    <span className="font-rt-mono">{searchData.tookMs}ms</span>
                    {searchData.truncated ? (
                      <span className="ml-2 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 text-[11px] font-medium text-[#92400E]">
                        Scan limit reached — narrow filters for complete results
                      </span>
                    ) : null}
                  </span>
                  <span>Sorted by relevance</span>
                </div>

                <div
                  id="results-list"
                  role="listbox"
                  aria-label="Matching files and lines"
                  className="dash-card min-h-0 flex-1 divide-y divide-[#E5E3EE] overflow-y-auto"
                >
                  {searchData.groups.map((group) => {
                    const groupKey = `${group.repo}:${group.path}`;
                    const isGroupSelected = groupKey === selectedFileKey;
                    const isCollapsed = Boolean(collapsedGroups[groupKey]);
                    return (
                      <div key={groupKey} className={isGroupSelected ? "result-file-selected" : ""}>
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((c) => ({ ...c, [groupKey]: !c[groupKey] }))
                          }
                          aria-expanded={!isCollapsed}
                          className="flex w-full items-center justify-between gap-2 border-b border-[#E5E3EE]/60 px-4 py-2 text-left transition-colors hover:bg-[#F5F5FA]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2A2FC9]"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <ChevronRight
                                aria-hidden="true"
                                className={`h-3.5 w-3.5 shrink-0 text-[#5D5C70] transition-transform duration-150 ${
                                  isCollapsed ? "" : "rotate-90"
                                }`}
                              />
                              <span className="truncate font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F]">
                                {group.path}
                              </span>
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-2 pl-5 text-[13px] leading-[18px] text-[#5D5C70]">
                              <span>
                                {group.repo} · {group.branch}
                              </span>
                              {group.stale ? (
                                <span className="dash-badge-amber rounded-full px-1 py-0.5 text-[12px] leading-[14px] font-medium">
                                  {group.stale}
                                </span>
                              ) : null}
                            </span>
                          </span>
                          <span className="shrink-0 rounded-full bg-[#EFECF9] px-2 py-1 font-rt-mono text-[12px] leading-[14px] font-medium text-[#5D5C70]">
                            {group.matchCount} {group.matchCount === 1 ? "match" : "matches"}
                          </span>
                        </button>

                        {!isCollapsed ? (
                          <div>
                            {group.matches.map((match) => {
                              const isLineSelected =
                                isGroupSelected && match.line === selectedLine;
                              return (
                                <button
                                  key={`${groupKey}:${match.line}`}
                                  type="button"
                                  role="option"
                                  aria-selected={isLineSelected}
                                  onClick={() => selectResult(group, match.line)}
                                  className={`group flex w-full items-start gap-2 border-b border-[#E5E3EE]/60 px-4 py-1 text-left transition-colors last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2A2FC9] ${
                                    isLineSelected
                                      ? "code-line-match"
                                      : "hover:bg-[#F7F7FA]"
                                  }`}
                                >
                                  <span
                                    className={`w-[28px] shrink-0 pt-0.5 text-right font-rt-mono text-[12px] leading-[16px] font-medium ${
                                      isLineSelected ? "text-[#2A2FC9]" : "text-[#5D5C70]"
                                    }`}
                                  >
                                    {match.line}
                                  </span>
                                  {match.isDefinition ? (
                                    <span className="dash-badge-indigo mt-0.5 shrink-0 rounded-[4px] px-1 py-0.5 font-rt-mono text-[10px] leading-[12px] font-medium">
                                      DEF
                                    </span>
                                  ) : null}
                                  <code className="min-w-0 flex-1 truncate font-rt-mono text-[12px] leading-[18px] text-[#14131F]">
                                    {renderHighlightedSnippet(
                                      match.snippet,
                                      match.ranges,
                                      match.isDefinition,
                                    )}
                                  </code>
                                  <span className="hidden shrink-0 text-[11px] font-medium text-[#2A2FC9] group-hover:inline">
                                    Open
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}

                  {searchData.nextCursor ? (
                    <div className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => void executeSearch(searchData.nextCursor!)}
                        className="rounded-[12px] border border-[#E5E3EE] bg-white px-4 py-1.5 text-xs font-medium text-[#2A2FC9] hover:bg-[#F7F7FA]"
                      >
                        Load more results
                      </button>
                    </div>
                  ) : null}
                </div>
              </section>

              {/* Right pane: selected file preview (55%) */}
              <section
                className={`dash-card min-h-0 min-w-0 flex-col overflow-hidden lg:flex lg:h-full ${
                  mobileShowPreview ? "flex" : "hidden lg:flex"
                }`}
                aria-label="File preview"
              >
                {previewData ? (
                  <>
                    <div className="flex shrink-0 flex-col gap-1 border-b border-[#E5E3EE] bg-white px-4 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2 font-rt-mono text-[12px] leading-[16px] font-medium">
                          <button
                            type="button"
                            onClick={() => setMobileShowPreview(false)}
                            className="rounded-md border border-[#E5E3EE] px-2 py-0.5 text-xs text-[#5D5C70] lg:hidden"
                          >
                            Back to results
                          </button>
                          <span className="truncate text-[#5D5C70]">{previewData.repo}</span>
                          <span className="text-[#5D5C70]">/</span>
                          <span className="truncate font-semibold text-[#14131F]">
                            {previewData.path}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <a
                            href={openFileHref}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-white px-2 py-1 text-[12px] leading-[16px] font-medium text-[#14131F] transition-colors hover:bg-[#F7F7FA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
                          >
                            <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Open file</span>
                          </a>
                          {aiEnabled && !selectedRepositoryAiExcluded ? <Link
                            href={askHref}
                            className="inline-flex items-center gap-1 rounded-[12px] bg-[#2A2FC9] px-2 py-1 text-[12px] leading-[16px] font-medium text-white transition-colors hover:bg-[#2226CA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
                          >
                            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Ask about this</span>
                          </Link> : <button type="button" disabled title={!aiEnabled ? "AI Investigations are turned off for this workspace" : "This repository is excluded from AI Investigations"} className="inline-flex cursor-not-allowed items-center gap-1 rounded-[12px] bg-[#2A2FC9] px-2 py-1 text-[12px] leading-[16px] font-medium text-white opacity-50"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" /><span>{selectedRepositoryAiExcluded ? "Repository excluded" : "AI paused"}</span></button>}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-[#5D5C70]">
                        <span className="inline-flex items-center gap-1 font-rt-mono text-[12px] leading-[16px] font-medium">
                          <GitBranch aria-hidden="true" className="h-3.5 w-3.5" />
                          {previewData.branch}
                        </span>
                        {previewData.commit ? (
                          <span className="font-rt-mono text-[12px] leading-[16px] font-medium">
                            commit{" "}
                            <span className="text-[#14131F]">{previewData.commit.slice(0, 7)}</span>
                          </span>
                        ) : null}
                        <span className="text-[13px] leading-[18px]">{previewData.language}</span>
                      </div>
                    </div>

                    <div
                      id="preview-code-container"
                      ref={previewContainerRef}
                      tabIndex={0}
                      className={`min-h-0 flex-1 overflow-auto bg-white py-2 font-rt-mono text-[12px] leading-[18px] transition-opacity duration-150 focus-visible:outline-none ${
                        isPreviewLoading ? "opacity-60" : "opacity-100"
                      }`}
                    >
                      {previewData.lines.map((line) => {
                        const isMatched = previewData.matchedLines.includes(line.n);
                        const matchItem = activeGroup?.matches.find((m) => m.line === line.n);
                        const ranges = isMatched ? highlightPreview(line.text) : [];
                        return (
                          <div
                            key={line.n}
                            data-line={line.n}
                            className={`flex px-4 py-[2px] ${isMatched ? "code-line-match" : ""}`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                const url = `${window.location.origin}/dashboard/search?q=${encodeURIComponent(query)}&repo=${encodeURIComponent(previewData.repo)}&file=${encodeURIComponent(previewData.path)}&line=${line.n}`;
                                void navigator.clipboard?.writeText(url);
                                setToastMessage("Link copied");
                              }}
                              title="Copy link to line"
                              className={`w-[36px] shrink-0 select-none pr-3 text-right hover:underline ${
                                isMatched ? "font-medium text-[#2A2FC9]" : "text-[#5D5C70]"
                              }`}
                            >
                              {line.n}
                            </button>
                            <pre
                              onClick={(e) => {
                                const selection = window.getSelection()?.toString().trim();
                                if (selection && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(selection)) {
                                  setSecondaryToken((curr) =>
                                    curr === selection ? null : selection,
                                  );
                                  e.stopPropagation();
                                }
                              }}
                              className="min-w-0 flex-1 whitespace-pre text-[#14131F]"
                            >
                              {renderHighlightedSnippet(
                                line.text,
                                ranges,
                                Boolean(matchItem?.isDefinition),
                                secondaryToken,
                              )}
                            </pre>
                          </div>
                        );
                      })}
                    </div>

                    {primarySymbol && referencesData ? (
                      <div
                        id="preview-symbol-footer"
                        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#E5E3EE] bg-[#F5F2FF]/40 px-4 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="dash-badge-indigo rounded-[4px] px-1 py-0.5 font-rt-mono text-[12px] leading-[16px] font-medium">
                            {referencesData.kind}
                          </span>
                          <code className="font-rt-mono text-[12px] leading-[16px] font-medium text-[#14131F]">
                            {referencesData.symbol}
                          </code>
                          <span className="text-[13px] leading-[18px] text-[#5D5C70]">
                            Defined at line {referencesData.definedAtLine} ·{" "}
                            {typeof referencesData.verifiedReferences === "number" &&
                            referencesData.verifiedReferences > 0
                              ? `${referencesData.verifiedReferences} verified, ${referencesData.totalReferences} total`
                              : `${referencesData.totalReferences} possible references`}{" "}
                            across {referencesData.totalFiles} files
                            {referencesData.truncated ? " (capped)" : ""}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setReferencesOpen(true)}
                          className="text-[12px] leading-[16px] font-medium text-[#2A2FC9] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
                        >
                          View all references
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : previewError ? (
                  <div
                    role="alert"
                    className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
                  >
                    <AlertCircle aria-hidden="true" className="h-6 w-6 text-[#DC2626]" />
                    <div className="max-w-sm space-y-1">
                      <p className="text-sm font-semibold text-[#14131F]">
                        Unable to preview file
                      </p>
                      <p className="text-xs leading-5 text-[#5D5C70]">{previewError}</p>
                    </div>
                    {activeGroup ? (
                      <button
                        type="button"
                        onClick={() => void loadPreview(activeGroup, selectedLine)}
                        className="inline-flex items-center gap-1 rounded-[12px] border border-[#E5E3EE] bg-white px-3 py-1.5 text-xs font-medium text-[#14131F] hover:bg-[#F7F7FA]"
                      >
                        <RefreshCw aria-hidden="true" className="h-3 w-3" />
                        <span>Retry preview</span>
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-[#5D5C70]">
                    Select a match to preview the file.
                  </div>
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      {/* References slide-over panel */}
      {referencesOpen && referencesData ? (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#14131F]/25"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setReferencesOpen(false);
          }}
        >
          <aside
            role="dialog"
            aria-label={`References to ${referencesData.symbol}`}
            className="flex h-full w-full max-w-md flex-col border-l border-[#E5E3EE] bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[#E5E3EE] px-4 py-3">
              <div>
                <h2 className="font-rt-mono text-sm font-semibold text-[#14131F]">
                  {referencesData.symbol}
                </h2>
                <p className="text-xs text-[#5D5C70]">
                  {referencesData.totalReferences} possible references across{" "}
                  {referencesData.totalFiles} files
                </p>
              </div>
              <button
                type="button"
                aria-label="Close references"
                onClick={() => setReferencesOpen(false)}
                className="rounded-lg p-1.5 text-[#5D5C70] hover:bg-[#F7F7FA] hover:text-[#14131F]"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 divide-y divide-[#E5E3EE] overflow-y-auto">
              {referencesData.groups.map((group) => (
                <div key={`${group.repo}:${group.path}`} className="p-3">
                  <p className="flex items-center gap-1.5 font-rt-mono text-xs font-medium text-[#14131F]">
                    <FileCode2 aria-hidden="true" className="h-3.5 w-3.5 text-[#5D5C70]" />
                    {group.path}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {group.references.map((ref) => (
                      <li key={`${group.path}:${ref.line}`}>
                        <button
                          type="button"
                          onClick={() => {
                            const matchGroup = searchData.groups.find(
                              (g) => g.repo === group.repo && g.path === group.path,
                            );
                            if (matchGroup) selectResult(matchGroup, ref.line);
                            setReferencesOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left font-rt-mono text-xs hover:bg-[#F5F5FA]"
                        >
                          <span className="w-8 shrink-0 text-right text-[#5D5C70]">{ref.line}</span>
                          {ref.isDefinition ? (
                            <span className="dash-badge-indigo shrink-0 rounded px-1 py-0 text-[10px] font-medium">
                              DEF
                            </span>
                          ) : ref.verified ? (
                            <span className="dash-badge-ready shrink-0 rounded px-1 py-0 text-[10px] font-medium">
                              REF
                            </span>
                          ) : null}
                          <span className="truncate text-[#14131F]">{ref.snippet}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </aside>
        </div>
      ) : null}

      {toastMessage ? (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 rounded-[12px] border border-[#C7CBF7] bg-white px-3.5 py-2 text-xs font-medium text-[#2A2FC9] shadow-lg"
        >
          {toastMessage}
        </div>
      ) : null}

      <DashboardSearchDialog
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onChoose={handleDialogChoose}
        repositoryResults={searchDialogRepos}
        investigationResults={[]}
        symbolResults={[]}
      />
    </div>
  );
}
