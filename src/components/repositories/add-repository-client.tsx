"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  Globe,
  Lock,
  Menu,
  RefreshCw,
  Search,
  SearchX,
} from "lucide-react";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchRepository,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
  type DashboardWorkspaceLink,
} from "@/components/dashboard/dashboard-sidebar";
import type { RepositoryVisibility } from "@/generated/prisma/enums";
import { linkSocial } from "@/lib/auth-client";

export interface AddRepositoryWorkspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
}

export interface AddRepositoryExistingRepo {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
}

export interface GitHubConnectionOverview {
  readonly configured: boolean;
  readonly connected: boolean;
  readonly login: string | null;
  readonly tokenValid: boolean;
}

interface GitHubRepositoryOption {
  readonly externalId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly visibility: RepositoryVisibility;
  readonly defaultBranch: string;
  readonly url: string;
}

type VisibilityFilter = "all" | "public" | "private";

function getInitials(value: string): string {
  const words = value.trim().split(/[\s-]+/).filter(Boolean);
  if (words.length > 1) {
    return `${words[0]?.[0] ?? ""}${words.at(-1)?.[0] ?? ""}`.toUpperCase();
  }
  return value.slice(0, 2).toUpperCase();
}

function getApiMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    payload.error &&
    typeof payload.error === "object" &&
    "message" in payload.error &&
    typeof payload.error.message === "string"
  ) {
    return payload.error.message;
  }
  return fallback;
}

function GitHubMark({ className = "h-4 w-4" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function AddRepositoryClient({
  user,
  workspaces,
  workspace,
  existingRepositories,
  githubStatus,
  fontClassName,
  loadError,
}: {
  readonly user: DashboardUser;
  readonly workspaces: readonly DashboardWorkspaceLink[];
  readonly workspace: AddRepositoryWorkspace | null;
  readonly existingRepositories: readonly AddRepositoryExistingRepo[];
  readonly githubStatus: GitHubConnectionOverview;
  readonly fontClassName: string;
  readonly loadError?: string | null;
}) {
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const canManageRepositories =
    workspace !== null &&
    (workspace.role === "OWNER" || workspace.role === "ADMIN");

  const [query, setQuery] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilter>("all");
  const [repositories, setRepositories] = useState<GitHubRepositoryOption[]>([]);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [isLoading, setIsLoading] = useState(
    githubStatus.connected && canManageRepositories,
  );
  const [hasLoaded, setHasLoaded] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [selectedFullName, setSelectedFullName] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [repoUrl, setRepoUrl] = useState("");
  const [isImportingUrl, setIsImportingUrl] = useState(false);
  const [urlImportError, setUrlImportError] = useState<string | null>(null);

  const importedFullNames = useMemo(
    () => new Set(existingRepositories.map((repo) => repo.fullName.toLowerCase())),
    [existingRepositories],
  );

  const repositoriesHref = workspace
    ? `/dashboard/repositories?workspace=${encodeURIComponent(workspace.id)}`
    : "/dashboard/repositories";

  const githubSettingsHref = workspace
    ? `/dashboard/settings/github?workspace=${encodeURIComponent(workspace.id)}`
    : "/dashboard/settings/github";

  const sidebarRepos = useMemo(
    () => existingRepositories.map((repo) => ({ id: repo.id, fullName: repo.fullName })),
    [existingRepositories],
  );

  const searchRepositories = useMemo<DashboardSearchRepository[]>(
    () =>
      existingRepositories.map((repo) => ({
        id: repo.id,
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        branch: repo.defaultBranch,
        commit: null,
        files: null,
      })),
    [existingRepositories],
  );

  const applyLoadedRepositories = useCallback(
    (
      loaded: GitHubRepositoryOption[],
      loadedPage: number,
      loadedHasNextPage: boolean,
    ) => {
      setRepositories(loaded);
      setPage(loadedPage);
      setHasNextPage(loadedHasNextPage);
      setHasLoaded(true);

      setSelectedFullName((current) => {
        const stillValid = loaded.find(
          (repo) =>
            repo.fullName === current &&
            repo.visibility === "PUBLIC" &&
            !importedFullNames.has(repo.fullName.toLowerCase()),
        );
        if (stillValid) return stillValid.fullName;
        const firstEligible = loaded.find(
          (repo) =>
            repo.visibility === "PUBLIC" &&
            !importedFullNames.has(repo.fullName.toLowerCase()),
        );
        return firstEligible?.fullName ?? null;
      });
    },
    [importedFullNames],
  );

  const loadRepositories = useCallback(
    async (targetPage: number) => {
      if (!githubStatus.connected || !canManageRepositories) return;
      setIsLoading(true);
      setFetchError(null);
      try {
        const response = await fetch(
          `/api/integrations/github/repositories?page=${targetPage}&perPage=30`,
          { method: "GET", cache: "no-store" },
        );
        const payload = (await response.json()) as {
          repositories?: GitHubRepositoryOption[];
          pagination?: { page: number; hasNextPage: boolean };
        };

        if (!response.ok || !payload.repositories || !payload.pagination) {
          setFetchError(
            getApiMessage(payload, "GitHub is unavailable. Please try again later."),
          );
          setHasLoaded(true);
          return;
        }

        applyLoadedRepositories(
          payload.repositories,
          payload.pagination.page,
          payload.pagination.hasNextPage,
        );
      } catch {
        setFetchError("GitHub is unavailable. Please try again later.");
        setHasLoaded(true);
      } finally {
        setIsLoading(false);
      }
    },
    [applyLoadedRepositories, canManageRepositories, githubStatus.connected],
  );

  useEffect(() => {
    if (!githubStatus.connected || !canManageRepositories) return;
    let cancelled = false;

    async function fetchInitialRepositories(): Promise<void> {
      try {
        const response = await fetch(
          "/api/integrations/github/repositories?page=1&perPage=30",
          { method: "GET", cache: "no-store" },
        );
        const payload = (await response.json()) as {
          repositories?: GitHubRepositoryOption[];
          pagination?: { page: number; hasNextPage: boolean };
        };
        if (cancelled) return;

        if (!response.ok || !payload.repositories || !payload.pagination) {
          setFetchError(
            getApiMessage(payload, "GitHub is unavailable. Please try again later."),
          );
          setHasLoaded(true);
          return;
        }

        applyLoadedRepositories(
          payload.repositories,
          payload.pagination.page,
          payload.pagination.hasNextPage,
        );
      } catch {
        if (!cancelled) {
          setFetchError("GitHub is unavailable. Please try again later.");
          setHasLoaded(true);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void fetchInitialRepositories();
    return () => {
      cancelled = true;
    };
  }, [applyLoadedRepositories, canManageRepositories, githubStatus.connected]);

  const filteredRepositories = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return repositories.filter((repo) => {
      const matchesQuery =
        !normalizedQuery ||
        repo.fullName.toLowerCase().includes(normalizedQuery) ||
        (repo.description?.toLowerCase().includes(normalizedQuery) ?? false);
      const matchesVisibility =
        visibilityFilter === "all" ||
        (visibilityFilter === "public" && repo.visibility === "PUBLIC") ||
        (visibilityFilter === "private" && repo.visibility !== "PUBLIC");
      return matchesQuery && matchesVisibility;
    });
  }, [query, repositories, visibilityFilter]);

  const selectedRepository = useMemo(
    () =>
      repositories.find(
        (repo) =>
          repo.fullName === selectedFullName &&
          repo.visibility === "PUBLIC" &&
          !importedFullNames.has(repo.fullName.toLowerCase()),
      ) ?? null,
    [importedFullNames, repositories, selectedFullName],
  );

  async function handleConnectGitHub(): Promise<void> {
    setConnectError(null);
    if (!githubStatus.configured) {
      setConnectError(
        "GitHub OAuth is not configured on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to enable linking.",
      );
      return;
    }

    setIsConnecting(true);
    try {
      const callbackPath = workspace
        ? `/dashboard/repositories/new?workspace=${encodeURIComponent(workspace.id)}&github=connected`
        : "/dashboard/repositories/new?github=connected";
      const errorPath = workspace
        ? `/dashboard/repositories/new?workspace=${encodeURIComponent(workspace.id)}&github=error`
        : "/dashboard/repositories/new?github=error";

      const result = await linkSocial({
        provider: "github",
        callbackURL: callbackPath,
        errorCallbackURL: errorPath,
      });

      if (result?.error) {
        setConnectError(
          result.error.message || "Failed to start GitHub account linking.",
        );
        setIsConnecting(false);
        return;
      }

      if (result?.data?.url && result.data.redirect === false) {
        window.location.assign(result.data.url);
      }
    } catch {
      setConnectError("An unexpected error occurred while starting GitHub linking.");
      setIsConnecting(false);
    }
  }

  async function handleAddRepository(): Promise<void> {
    if (!workspace || !selectedRepository || isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace.id)}/repositories/import`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            owner: selectedRepository.owner,
            name: selectedRepository.name,
          }),
        },
      );
      const payload = (await response.json()) as {
        repository?: { id: string };
      };

      if (!response.ok || !payload.repository) {
        setSubmitError(
          getApiMessage(
            payload,
            `Unable to import ${selectedRepository.fullName}.`,
          ),
        );
        return;
      }

      router.push(
        `/workspaces/${encodeURIComponent(workspace.id)}/repositories/${encodeURIComponent(payload.repository.id)}`,
      );
      router.refresh();
    } catch {
      setSubmitError(
        `Network error while importing ${selectedRepository.fullName}.`,
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleImportByUrl(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!workspace || isImportingUrl) return;
    const trimmedUrl = repoUrl.trim();
    if (!trimmedUrl) {
      setUrlImportError("Enter a GitHub repository URL (e.g. https://github.com/owner/repo).");
      return;
    }
    setUrlImportError(null);
    setIsImportingUrl(true);
    try {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace.id)}/repositories/import`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: trimmedUrl }),
        },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        repository?: { id: string };
      };
      if (!response.ok || !payload.repository) {
        setUrlImportError(
          getApiMessage(payload, "Unable to import this GitHub repository URL."),
        );
        return;
      }
      router.push(
        `/workspaces/${encodeURIComponent(workspace.id)}/repositories/${encodeURIComponent(payload.repository.id)}`,
      );
      router.refresh();
    } catch {
      setUrlImportError("Network error while importing the GitHub repository URL.");
    } finally {
      setIsImportingUrl(false);
    }
  }

  const displayAccountName = githubStatus.login ?? user.name;
  const accountInitials = getInitials(displayAccountName || user.email);
  const mobileMenu = (
    <button
      type="button"
      aria-label="Open navigation"
      onClick={() => setMobileSidebarOpen(true)}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#e5e3ee] bg-white text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] lg:hidden"
    >
      <Menu aria-hidden="true" className="h-4 w-4" />
    </button>
  );

  return (
    <div className={`dashboard-page min-h-screen bg-[#f7f7fa] text-[#14131f] ${fontClassName}`}>
      <DashboardSidebar
        user={user}
        repositories={sidebarRepos}
        selectedRepository={null}
        workspaces={workspaces}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={repositoriesHref}
        activeItem="repositories"
        workspaceName={workspace?.name ?? "No workspace"}
        workspaceId={workspace?.id}
        isDemoWorkspace={false}
        evolutionHref={`/dashboard/evolution?workspace=${encodeURIComponent(workspace?.id ?? "")}`}
        onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(repo) => {
          if (workspace) {
            router.push(
              `/workspaces/${encodeURIComponent(workspace.id)}/repositories/${encodeURIComponent(repo.id)}`,
            );
          }
        }}
      />

      <div
        className={`flex min-h-screen flex-col transition-[padding] duration-200 ${
          sidebarCollapsed ? "lg:pl-[76px]" : "lg:pl-[300px]"
        }`}
      >
        <DashboardHeader
          user={user}
          workspaceName={workspace?.name ?? "Workspaces"}
          subBreadcrumb="Repositories"
          pageTitle="Add repository"
          compact
          compactSearch
          onOpenSearch={() => setSearchOpen(true)}
          mobileMenuButton={mobileMenu}
          notifications={[]}
        />

        <main className="mx-auto flex w-full max-w-[880px] flex-1 flex-col gap-6 px-4 py-8 sm:px-6 lg:px-8">
          <header className="flex flex-col gap-1">
            <h1 className="font-headline text-[20px] font-semibold leading-[28px] tracking-[-0.25px] text-[#14131f]">
              Add a repository
            </h1>
            <p className="text-[15px] leading-[22px] text-[#5d5c70]">
              Connect a public GitHub repository to explore its architecture, dependencies, and evolution.
            </p>
          </header>

          {loadError ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-[#f3b3b3] bg-[#fff5f5] px-4 py-3 text-sm text-[#9a2b2b]"
            >
              <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{loadError}</span>
            </div>
          ) : null}

          {!workspace ? (
            <section className="flex flex-col items-center gap-3 rounded-xl border border-[#e5e3ee] bg-white p-8 text-center">
              <h2 className="font-headline text-[16px] font-semibold text-[#14131f]">
                No workspace selected
              </h2>
              <p className="max-w-md text-[13px] leading-[18px] text-[#5d5c70]">
                Create or select a workspace before adding a GitHub repository.
              </p>
              <Link
                href="/workspaces"
                className="inline-flex items-center gap-2 rounded-md bg-[#2a2fc9] px-4 py-2 text-[14px] font-medium text-white transition-colors hover:bg-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] focus-visible:ring-offset-2"
              >
                Go to workspaces
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
            </section>
          ) : !canManageRepositories ? (
            <section
              role="alert"
              className="flex flex-col items-center gap-3 rounded-xl border border-[#e5e3ee] bg-white p-8 text-center"
            >
              <Lock aria-hidden="true" className="h-5 w-5 text-[#5d5c70]" />
              <h2 className="font-headline text-[16px] font-semibold text-[#14131f]">
                Admin or owner permission required
              </h2>
              <p className="max-w-md text-[13px] leading-[18px] text-[#5d5c70]">
                Only workspace owners and admins can import GitHub repositories into {workspace.name}.
              </p>
              <Link
                href={repositoriesHref}
                className="inline-flex items-center rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-[14px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
              >
                Back to repositories
              </Link>
            </section>
          ) : (
            <>
              <section
                aria-label="Import repository by GitHub URL"
                className="rounded-xl border border-[#e5e3ee] bg-white p-5"
              >
                <div className="flex flex-col gap-1">
                  <h2 className="font-headline text-[16px] font-semibold text-[#14131f]">
                    Import from GitHub URL
                  </h2>
                  <p className="text-[13px] leading-[18px] text-[#5d5c70]">
                    Paste a public GitHub repository HTTPS URL to import and start indexing immediately. Private repositories require connecting GitHub first.
                  </p>
                </div>
                <form
                  onSubmit={(event) => void handleImportByUrl(event)}
                  className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center"
                >
                  <label htmlFor="github-repo-url-input" className="sr-only">
                    GitHub repository URL
                  </label>
                  <input
                    id="github-repo-url-input"
                    type="url"
                    value={repoUrl}
                    onChange={(event) => {
                      setRepoUrl(event.target.value);
                      if (urlImportError) setUrlImportError(null);
                    }}
                    placeholder="https://github.com/vercel/next.js"
                    disabled={isImportingUrl}
                    className="min-w-0 flex-1 rounded-md border border-[#e5e3ee] bg-white px-3 py-2 text-[14px] leading-[20px] text-[#14131f] placeholder:text-[#727183] focus:border-[#2226ca] focus:outline-none focus:ring-1 focus:ring-[#2226ca] disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={isImportingUrl}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-[#2a2fc9] px-4 py-2 text-[14px] font-medium text-white transition-colors hover:bg-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>{isImportingUrl ? "Importing…" : "Import repository"}</span>
                    <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </button>
                </form>
                {urlImportError ? (
                  <p role="alert" className="mt-2.5 text-xs text-[#9a2b2b]">
                    {urlImportError}
                  </p>
                ) : null}
              </section>

              {!githubStatus.connected ? (
                <section
                  aria-label="GitHub not connected"
                  className="flex flex-col items-center gap-4 rounded-xl border border-[#e5e3ee] bg-white p-8 text-center"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[#e5e3ee] bg-[#efecf9] text-[#14131f]">
                    <GitHubMark className="h-5 w-5" />
                  </div>
                  <div className="flex max-w-md flex-col gap-1">
                    <h2 className="font-headline text-[16px] font-semibold text-[#14131f]">
                      GitHub not connected
                    </h2>
                    <p className="text-[13px] leading-[18px] text-[#5d5c70]">
                      Connect your GitHub account to browse your repositories or import private repositories.
                    </p>
                  </div>
                  {connectError ? (
                    <div
                      role="alert"
                      className="max-w-md rounded-lg border border-[#f3b3b3] bg-[#fff5f5] px-4 py-2.5 text-xs text-[#9a2b2b]"
                    >
                      {connectError}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Link
                      href={repositoriesHref}
                      className="rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-[14px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
                    >
                      Cancel
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleConnectGitHub()}
                      disabled={isConnecting}
                      className="inline-flex items-center gap-2 rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-[14px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span>{isConnecting ? "Connecting…" : "Connect GitHub"}</span>
                      <ArrowRight aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </div>
                </section>
              ) : (
                <>
              {/* GitHub Account Identity & Status Bar */}
              <section
                aria-label="Connected GitHub account"
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#e5e3ee] bg-white px-4 py-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="relative shrink-0">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e5e3ee] bg-[#e0e0ff] text-[13px] font-medium text-[#252969]">
                      {accountInitials}
                    </div>
                    <span
                      aria-hidden="true"
                      className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-white bg-[#1b1b24] text-white"
                    >
                      <GitHubMark className="h-2.5 w-2.5" />
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[14px] font-medium text-[#14131f]">
                        {displayAccountName}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-medium ${
                          githubStatus.tokenValid
                            ? "border-[#a7f3d0] bg-[#ecfdf5] text-[#065f46]"
                            : "border-[#fde68a] bg-[#fffbeb] text-[#92400e]"
                        }`}
                      >
                        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                        {githubStatus.tokenValid ? "Connected" : "Reconnect required"}
                      </span>
                    </div>
                    <span className="text-[13px] leading-[18px] text-[#5d5c70]">
                      GitHub OAuth connected · Public repositories can be imported into {workspace.name}
                    </span>
                  </div>
                </div>

                <Link
                  href={githubSettingsHref}
                  className="shrink-0 rounded text-[12px] font-medium text-[#5d5c70] transition-colors hover:text-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
                >
                  Manage GitHub account
                </Link>
              </section>

              {/* Search, Visibility Filter, and Sync Toolbar */}
              <section
                aria-label="Filter GitHub repositories"
                className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center"
              >
                <div className="relative min-w-0 flex-1">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5d5c70]"
                  />
                  <input
                    id="repo-search-input"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search repositories by name or description..."
                    aria-label="Search repositories"
                    className="w-full rounded-md border border-[#e5e3ee] bg-white py-2 pl-9 pr-3 text-[15px] leading-[22px] text-[#14131f] placeholder:text-[#727183] focus:border-[#2226ca] focus:outline-none focus:ring-1 focus:ring-[#2226ca]"
                  />
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <div
                    role="tablist"
                    aria-label="Visibility filter"
                    className="inline-flex items-center gap-1 rounded-md border border-[#e5e3ee] bg-[#efecf9] p-1"
                  >
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "public", label: "Public" },
                        { id: "private", label: "Private" },
                      ] as const
                    ).map((tab) => {
                      const active = visibilityFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setVisibilityFilter(tab.id)}
                          className={`rounded px-2.5 py-1 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] ${
                            active
                              ? "border border-[#e5e3ee] bg-white text-[#14131f]"
                              : "border border-transparent text-[#5d5c70] hover:text-[#1b1b24]"
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => void loadRepositories(page)}
                    disabled={isLoading}
                    aria-label="Refresh repository list"
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#e5e3ee] bg-white px-3 py-2 text-[12px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] disabled:opacity-60"
                  >
                    <RefreshCw
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`}
                    />
                    <span>Sync</span>
                  </button>
                </div>
              </section>

              {fetchError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f3b3b3] bg-[#fff5f5] px-4 py-3 text-sm text-[#9a2b2b]"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
                    <span>{fetchError}</span>
                  </div>
                  <Link
                    href={githubSettingsHref}
                    className="text-xs font-medium text-[#2226ca] hover:underline"
                  >
                    Check GitHub connection
                  </Link>
                </div>
              ) : null}

              {submitError ? (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl border border-[#f3b3b3] bg-[#fff5f5] px-4 py-3 text-sm text-[#9a2b2b]"
                >
                  <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              ) : null}

              {/* Loading Skeleton */}
              {isLoading && !hasLoaded ? (
                <section
                  aria-label="Loading repositories"
                  className="divide-y divide-[#e5e3ee] overflow-hidden rounded-xl border border-[#e5e3ee] bg-white"
                >
                  {[0, 1, 2].map((row) => (
                    <div key={row} className="flex items-center justify-between gap-4 px-4 py-4">
                      <div className="flex flex-1 items-start gap-4">
                        <div className="mt-0.5 h-4 w-4 shrink-0 animate-pulse rounded-full bg-[#e5e3ee]" />
                        <div className="flex max-w-md flex-1 flex-col gap-2">
                          <div className="h-4 w-48 animate-pulse rounded bg-[#e5e3ee]" />
                          <div className="h-3 w-72 animate-pulse rounded bg-[#e5e3ee]" />
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-2">
                        <div className="h-3 w-14 animate-pulse rounded bg-[#e5e3ee]" />
                        <div className="h-3 w-20 animate-pulse rounded bg-[#e5e3ee]" />
                      </div>
                    </div>
                  ))}
                </section>
              ) : filteredRepositories.length === 0 ? (
                <section
                  aria-label="No repositories found"
                  className="flex flex-col items-center gap-2 rounded-xl border border-[#e5e3ee] bg-white p-8 text-center"
                >
                  <SearchX aria-hidden="true" className="h-5 w-5 text-[#5d5c70]" />
                  <h2 className="font-headline text-[16px] font-semibold text-[#14131f]">
                    No repositories found
                  </h2>
                  <p className="text-[13px] leading-[18px] text-[#5d5c70]">
                    {repositories.length === 0
                      ? "No repositories were returned for your connected GitHub account."
                      : "Try another search or change your filters."}
                  </p>
                  {query || visibilityFilter !== "all" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery("");
                        setVisibilityFilter("all");
                      }}
                      className="mt-1 rounded-md border border-[#e5e3ee] bg-white px-4 py-1.5 text-[12px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
                    >
                      Reset filters
                    </button>
                  ) : null}
                </section>
              ) : (
                <section
                  role="radiogroup"
                  aria-label="Available GitHub repositories"
                  className="divide-y divide-[#e5e3ee] overflow-hidden rounded-xl border border-[#e5e3ee] bg-white"
                >
                  {filteredRepositories.map((repo) => {
                    const isPublic = repo.visibility === "PUBLIC";
                    const isImported = importedFullNames.has(repo.fullName.toLowerCase());
                    const selectable = isPublic && !isImported;
                    const isSelected = selectable && selectedRepository?.fullName === repo.fullName;

                    return (
                      <button
                        key={repo.externalId}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        aria-disabled={!selectable}
                        disabled={!selectable}
                        onClick={() => {
                          if (selectable) {
                            setSelectedFullName(repo.fullName);
                            setSubmitError(null);
                          }
                        }}
                        className={`flex w-full items-start justify-between gap-4 px-4 py-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2226ca] ${
                          isSelected
                            ? "bg-[#f5f6ff] shadow-[inset_3px_0_0_#2a2fc9] hover:bg-[#f0f2ff]"
                            : selectable
                              ? "hover:bg-[#f7f7fa]"
                              : "cursor-not-allowed bg-[#faf9fd] opacity-75"
                        }`}
                      >
                        <div className="flex min-w-0 items-start gap-4">
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              isSelected
                                ? "border-[#2226ca] bg-[#2226ca]"
                                : "border-[#e5e3ee] bg-white"
                            }`}
                          >
                            {isSelected ? (
                              <span className="h-1.5 w-1.5 rounded-full bg-white" />
                            ) : null}
                          </span>
                          <div className="flex min-w-0 flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[16px] font-semibold leading-[24px] tracking-[-0.1px] text-[#14131f]">
                                {repo.fullName}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-full border border-[#e5e3ee] bg-[#f0eff6] px-2 py-0.5 text-[12px] font-medium text-[#5d5c70]">
                                {isPublic ? (
                                  <Globe aria-hidden="true" className="h-3 w-3" />
                                ) : (
                                  <Lock aria-hidden="true" className="h-3 w-3" />
                                )}
                                {isPublic
                                  ? "Public"
                                  : repo.visibility === "INTERNAL"
                                    ? "Internal"
                                    : "Private"}
                              </span>
                              {isImported ? (
                                <span className="inline-flex items-center rounded-full border border-[#c7cbf7] bg-[#eef0ff] px-2 py-0.5 text-[12px] font-medium text-[#2a2fc9]">
                                  Imported
                                </span>
                              ) : !isPublic ? (
                                <span className="inline-flex items-center rounded-full border border-[#e5e3ee] bg-white px-2 py-0.5 text-[12px] font-medium text-[#5d5c70]">
                                  Public only
                                </span>
                              ) : null}
                            </div>
                            <p className="text-[13px] leading-[18px] text-[#5d5c70]">
                              {repo.description || "No description provided."}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-1 tabular-nums">
                          <span className="inline-flex items-center gap-1 font-rt-mono text-[12px] font-medium text-[#5d5c70]">
                            <GitBranch aria-hidden="true" className="h-3.5 w-3.5" />
                            {repo.defaultBranch}
                          </span>
                          <span className="text-[12px] leading-[16px] text-[#5d5c70]">
                            {isImported
                              ? "Already in workspace"
                              : isPublic
                                ? "Ready to import"
                                : "Unsupported"}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </section>
              )}

              {page > 1 || hasNextPage ? (
                <div className="flex items-center justify-between text-xs text-[#5d5c70]">
                  <span>Page {page}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1 || isLoading}
                      onClick={() => void loadRepositories(Math.max(1, page - 1))}
                      className="rounded-md border border-[#e5e3ee] bg-white px-3 py-1.5 font-medium text-[#14131f] hover:bg-[#f5f2ff] disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={!hasNextPage || isLoading}
                      onClick={() => void loadRepositories(page + 1)}
                      className="rounded-md border border-[#e5e3ee] bg-white px-3 py-1.5 font-medium text-[#14131f] hover:bg-[#f5f2ff] disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Selected Repository Summary & Footer Actions */}
              <section
                aria-label="Selected repository summary"
                className="flex flex-col justify-between gap-4 rounded-xl border border-[#e5e3ee] bg-white px-4 py-4 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-[12px] font-medium text-[#5d5c70]">
                    Selected repository
                  </span>
                  {selectedRepository ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="truncate text-[16px] font-semibold leading-[24px] tracking-[-0.1px] text-[#14131f]">
                        {selectedRepository.fullName}
                      </span>
                      <span className="rounded-full border border-[#e5e3ee] bg-[#f0eff6] px-2 py-0.5 text-[12px] font-medium text-[#5d5c70]">
                        Public
                      </span>
                      <span className="inline-flex items-center gap-1 font-rt-mono text-[12px] font-medium text-[#5d5c70]">
                        <GitBranch aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>{selectedRepository.defaultBranch}</span>
                      </span>
                    </div>
                  ) : (
                    <span className="text-[14px] text-[#5d5c70]">
                      Select an available public repository above to import.
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center justify-end gap-2">
                  <Link
                    href={repositoriesHref}
                    className="rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-[14px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
                  >
                    Cancel
                  </Link>
                  <button
                    type="button"
                    onClick={() => void handleAddRepository()}
                    disabled={!selectedRepository || isSubmitting}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#2a2fc9] px-4 py-2 text-[14px] font-medium text-white transition-colors hover:bg-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isSubmitting ? "Adding…" : "Add repository"}
                  </button>
                </div>
              </section>
                </>
              )}
            </>
          )}
        </main>
      </div>

      <DashboardSearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onChoose={(selection) => {
          setSearchOpen(false);
          if (workspace) {
            router.push(
              `/workspaces/${encodeURIComponent(workspace.id)}/repositories/${encodeURIComponent(selection.repositoryId)}`,
            );
          }
        }}
        repositoryResults={searchRepositories}
        investigationResults={[]}
        symbolResults={[]}
      />
    </div>
  );
}
