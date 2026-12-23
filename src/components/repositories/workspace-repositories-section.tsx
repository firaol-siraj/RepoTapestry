"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, GitFork, Plus, RefreshCw, Search } from "lucide-react";
import type {
  IndexingStatus,
  RepositoryProvider,
  RepositoryVisibility,
  WorkspaceRole,
} from "@/generated/prisma/enums";

export interface SerializedRepositoryItem {
  id: string;
  workspaceId: string;
  provider: RepositoryProvider;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  visibility: RepositoryVisibility;
  indexingStatus: IndexingStatus;
  revisionCount: number;
  graphNodeCount: number;
  investigationCount: number;
  createdAt: string;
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

interface WorkspaceRepositoriesSectionProps {
  workspaceId: string;
  userRole: WorkspaceRole;
  initialRepositories: SerializedRepositoryItem[];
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

export function WorkspaceRepositoriesSection({
  workspaceId,
  userRole,
  initialRepositories,
}: WorkspaceRepositoriesSectionProps) {
  const router = useRouter();
  const [repositories, setRepositories] =
    useState<SerializedRepositoryItem[]>(initialRepositories);
  const [owner, setOwner] = useState("");
  const [name, setName] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [visibility, setVisibility] = useState<RepositoryVisibility>("PRIVATE");
  const [isCreating, setIsCreating] = useState(false);
  const [showManualForm, setShowManualForm] = useState(false);
  const [showDiscovery, setShowDiscovery] = useState(false);
  const [discovered, setDiscovered] = useState<GitHubRepositoryOption[]>([]);
  const [discoveryPage, setDiscoveryPage] = useState(1);
  const [discoveryHasNext, setDiscoveryHasNext] = useState(false);
  const [hasLoadedDiscovery, setHasLoadedDiscovery] = useState(false);
  const [isLoadingDiscovery, setIsLoadingDiscovery] = useState(false);
  const [importingFullName, setImportingFullName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);

  const canManageRepositories = userRole === "OWNER" || userRole === "ADMIN";

  async function loadGitHubRepositories(page: number): Promise<void> {
    setIsLoadingDiscovery(true);
    setDiscoveryError(null);
    try {
      const response = await fetch(
        `/api/integrations/github/repositories?page=${page}&perPage=30`,
        { method: "GET", cache: "no-store" },
      );
      const payload = (await response.json()) as {
        repositories?: GitHubRepositoryOption[];
        pagination?: { page: number; hasNextPage: boolean };
      };

      if (!response.ok || !payload.repositories || !payload.pagination) {
        setDiscoveryError(
          getApiMessage(payload, "Unable to load GitHub repositories."),
        );
        return;
      }

      setDiscovered(payload.repositories);
      setDiscoveryPage(payload.pagination.page);
      setDiscoveryHasNext(payload.pagination.hasNextPage);
      setHasLoadedDiscovery(true);
    } catch {
      setDiscoveryError("Network error while loading GitHub repositories.");
    } finally {
      setIsLoadingDiscovery(false);
    }
  }

  function openDiscovery(): void {
    setShowManualForm(false);
    if (showDiscovery) {
      setShowDiscovery(false);
      return;
    }
    setShowDiscovery(true);
    if (!hasLoadedDiscovery) void loadGitHubRepositories(1);
  }

  async function handleImport(repository: GitHubRepositoryOption): Promise<void> {
    setError(null);
    setSuccess(null);
    setDiscoveryError(null);
    setImportingFullName(repository.fullName);
    try {
      const response = await fetch(
        `/api/workspaces/${workspaceId}/repositories/import`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner: repository.owner, name: repository.name }),
        },
      );
      const payload = (await response.json()) as {
        repository?: Omit<SerializedRepositoryItem, "graphNodeCount" | "investigationCount"> & {
          currentRevisionId?: string | null;
        };
      };

      if (!response.ok || !payload.repository) {
        setDiscoveryError(
          getApiMessage(payload, `Unable to import ${repository.fullName}.`),
        );
        return;
      }

      const imported: SerializedRepositoryItem = {
        ...payload.repository,
        graphNodeCount: 0,
        investigationCount: 0,
      };
      setRepositories((previous) => [imported, ...previous]);
      setSuccess(`Imported ${repository.fullName} into this workspace.`);
      router.refresh();
    } catch {
      setDiscoveryError(`Network error while importing ${repository.fullName}.`);
    } finally {
      setImportingFullName(null);
    }
  }

  async function handleRegister(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmedOwner = owner.trim();
    const trimmedName = name.trim();
    const trimmedBranch = defaultBranch.trim() || "main";
    if (!trimmedOwner || !trimmedName) {
      setError("Repository owner and name are required.");
      return;
    }

    setIsCreating(true);
    try {
      const response = await fetch(
        `/api/workspaces/${workspaceId}/repositories`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "GITHUB",
            owner: trimmedOwner,
            name: trimmedName,
            defaultBranch: trimmedBranch,
            visibility,
          }),
        },
      );

      const payload = (await response.json()) as {
        repository?: SerializedRepositoryItem;
      };
      if (!response.ok || !payload.repository) {
        setError(getApiMessage(payload, "Failed to register repository."));
        return;
      }

      setRepositories((previous) => [payload.repository!, ...previous]);
      setOwner("");
      setName("");
      setDefaultBranch("main");
      setVisibility("PRIVATE");
      setSuccess(`Registered ${payload.repository.fullName}.`);
      router.refresh();
    } catch {
      setError("Network error while registering repository.");
    } finally {
      setIsCreating(false);
    }
  }

  return (
    <section id="workspace-repositories" className="scroll-mt-24 rounded-2xl border border-[#26354A] bg-[#0B1628] p-5 shadow-xl shadow-black/10 sm:p-7">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#7DD3FC]">
            Workspace sources
          </p>
          <h2 className="mt-1 text-xl font-semibold text-[#E2EAF8]">Repositories</h2>
          <p className="mt-1 text-sm text-[#A7B6CA]">
            Import GitHub repositories or register an existing source.
          </p>
        </div>
        <span className="w-fit rounded-full border border-[#34445A] bg-[#111F33] px-3 py-1.5 text-sm text-[#B8C5D8]">
          {repositories.length} {repositories.length === 1 ? "repository" : "repositories"}
        </span>
      </div>

      {error ? (
        <div role="alert" className="mt-5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      ) : null}
      {success ? (
        <div role="status" className="mt-5 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">
          {success}
        </div>
      ) : null}

      {canManageRepositories ? (
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={openDiscovery}
            className={`inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DD3FC] ${showDiscovery ? "bg-[#164E63] text-[#BAE6FD]" : "border border-[#34445A] bg-[#111F33] text-[#D7E2F3] hover:border-[#5A718F]"}`}
          >
            <GitFork className="h-4 w-4" />
            Browse GitHub
          </button>
          <button
            type="button"
            onClick={() => {
              setShowDiscovery(false);
              setShowManualForm((visible) => !visible);
            }}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#34445A] bg-[#111F33] px-4 py-2 text-sm font-medium text-[#D7E2F3] transition hover:border-[#5A718F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DD3FC]"
          >
            <Plus className="h-4 w-4" />
            Add manually
          </button>
        </div>
      ) : null}

      {showDiscovery && canManageRepositories ? (
        <div className="mt-4 rounded-xl border border-[#34445A] bg-[#081426] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold text-[#D7E2F3]">Choose a repository</h3>
              <p className="mt-1 text-sm text-[#93A2B7]">
                Showing repositories available to your connected GitHub account.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadGitHubRepositories(discoveryPage)}
              disabled={isLoadingDiscovery}
              className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-[#34445A] px-3 py-1.5 text-xs font-medium text-[#B8C5D8] hover:border-[#5A718F] disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoadingDiscovery ? "animate-spin" : ""}`} />
              Refresh list
            </button>
          </div>

          {discoveryError ? (
            <div role="alert" className="mt-4 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
              <p>{discoveryError}</p>
              {discoveryError.toLowerCase().includes("github") || discoveryError.toLowerCase().includes("authorization") ? (
                <Link href="/dashboard" className="mt-2 inline-flex items-center gap-1 font-medium text-[#7DD3FC] hover:underline">
                  Check GitHub connection <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              ) : null}
            </div>
          ) : null}

          {isLoadingDiscovery && discovered.length === 0 ? (
            <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-[#34445A] bg-[#111F33] p-5 text-sm text-[#A7B6CA]">
              <RefreshCw className="h-4 w-4 animate-spin text-[#7DD3FC]" /> Loading repositories from GitHub…
            </div>
          ) : !isLoadingDiscovery && hasLoadedDiscovery && discovered.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed border-[#34445A] p-6 text-center text-sm text-[#A7B6CA]">
              No repositories are available to import from this GitHub account.
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-[#26354A]">
              {discovered.map((repository) => {
                const isImported = repositories.some(
                  (item) => item.fullName.toLowerCase() === repository.fullName.toLowerCase(),
                );
                const isImporting = importingFullName === repository.fullName;
                return (
                  <li key={repository.externalId} className="flex flex-col gap-3 py-4 first:pt-1 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <a href={repository.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium text-[#D7E2F3] hover:text-[#7DD3FC]">
                        {repository.fullName}<ArrowUpRight className="h-3.5 w-3.5" />
                      </a>
                      <p className="mt-1 line-clamp-2 text-sm text-[#93A2B7]">
                        {repository.description || "No description provided."}
                      </p>
                      <p className="mt-1 font-mono text-xs text-[#8191A8]">
                        {repository.defaultBranch} · {repository.visibility.toLowerCase()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleImport(repository)}
                      disabled={isImported || importingFullName !== null}
                      className="inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#38BDF8] px-3.5 py-2 text-xs font-semibold text-[#062033] transition hover:brightness-110 disabled:cursor-not-allowed disabled:border disabled:border-[#34445A] disabled:bg-[#1B2A40] disabled:text-[#93A2B7]"
                    >
                      {isImporting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : null}
                      {isImporting ? "Importing…" : isImported ? "Imported" : "Import"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {hasLoadedDiscovery && discovered.length > 0 ? (
            <div className="mt-3 flex items-center justify-between border-t border-[#26354A] pt-3 text-xs text-[#93A2B7]">
              <span>Page {discoveryPage}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void loadGitHubRepositories(discoveryPage - 1)}
                  disabled={discoveryPage <= 1 || isLoadingDiscovery}
                  className="rounded-md border border-[#34445A] px-3 py-1.5 text-[#B8C5D8] hover:border-[#5A718F] disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => void loadGitHubRepositories(discoveryPage + 1)}
                  disabled={!discoveryHasNext || isLoadingDiscovery}
                  className="rounded-md border border-[#34445A] px-3 py-1.5 text-[#B8C5D8] hover:border-[#5A718F] disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {showManualForm && canManageRepositories ? (
        <form onSubmit={handleRegister} className="mt-4 grid gap-3 rounded-xl border border-[#34445A] bg-[#081426] p-4 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
          <div>
            <label htmlFor="repo-owner" className="block text-xs font-medium text-[#B8C5D8]">Owner / Org</label>
            <input id="repo-owner" type="text" required value={owner} onChange={(event) => setOwner(event.target.value)} disabled={isCreating} placeholder="vercel" className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#0B1628] px-3 py-2.5 text-sm text-[#E2EAF8] placeholder:text-[#718198] focus:border-[#38BDF8] focus:outline-none focus:ring-1 focus:ring-[#38BDF8] disabled:opacity-60" />
          </div>
          <div>
            <label htmlFor="repo-name" className="block text-xs font-medium text-[#B8C5D8]">Repository name</label>
            <input id="repo-name" type="text" required value={name} onChange={(event) => setName(event.target.value)} disabled={isCreating} placeholder="next.js" className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#0B1628] px-3 py-2.5 text-sm text-[#E2EAF8] placeholder:text-[#718198] focus:border-[#38BDF8] focus:outline-none focus:ring-1 focus:ring-[#38BDF8] disabled:opacity-60" />
          </div>
          <div>
            <label htmlFor="repo-branch" className="block text-xs font-medium text-[#B8C5D8]">Default branch</label>
            <input id="repo-branch" type="text" required value={defaultBranch} onChange={(event) => setDefaultBranch(event.target.value)} disabled={isCreating} placeholder="main" className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#0B1628] px-3 py-2.5 font-mono text-sm text-[#E2EAF8] placeholder:text-[#718198] focus:border-[#38BDF8] focus:outline-none focus:ring-1 focus:ring-[#38BDF8] disabled:opacity-60" />
          </div>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="repo-visibility" className="block text-xs font-medium text-[#B8C5D8]">Visibility</label>
              <select id="repo-visibility" value={visibility} onChange={(event) => setVisibility(event.target.value as RepositoryVisibility)} disabled={isCreating} className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#0B1628] px-2.5 py-2.5 text-sm text-[#E2EAF8] focus:border-[#38BDF8] focus:outline-none">
                <option value="PRIVATE">Private</option>
                <option value="PUBLIC">Public</option>
                <option value="INTERNAL">Internal</option>
              </select>
            </div>
            <button type="submit" disabled={isCreating} className="self-end rounded-lg bg-[#38BDF8] px-4 py-2.5 text-sm font-semibold text-[#062033] transition hover:brightness-110 disabled:opacity-60">
              {isCreating ? "Adding…" : "Add"}
            </button>
          </div>
        </form>
      ) : null}

      {repositories.length === 0 ? (
        <div className="mt-5 rounded-xl border border-dashed border-[#34445A] p-8 text-center">
          <Search className="mx-auto h-5 w-5 text-[#8191A8]" />
          <p className="mt-3 text-sm font-medium text-[#D7E2F3]">No repositories connected yet</p>
          <p className="mt-1 text-sm text-[#93A2B7]">
            {canManageRepositories ? "Browse GitHub or add a repository to start building your architecture map." : "Ask a workspace owner or admin to connect a repository."}
          </p>
        </div>
      ) : (
        <ul className="mt-5 divide-y divide-[#26354A] border-t border-[#26354A]">
          {repositories.map((repository) => (
            <li key={repository.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <Link href={`/workspaces/${workspaceId}/repositories/${repository.id}`} className="text-sm font-semibold text-[#D7E2F3] transition-colors hover:text-[#7DD3FC]">
                  {repository.fullName}
                </Link>
                <p className="mt-1 text-xs text-[#93A2B7]">
                  {repository.provider} · branch <code className="font-mono text-[#B8C5D8]">{repository.defaultBranch}</code> · {repository.revisionCount} {repository.revisionCount === 1 ? "revision" : "revisions"} · {repository.graphNodeCount} nodes
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-[#34445A] bg-[#111F33] px-2.5 py-1 text-xs text-[#B8C5D8]">{repository.visibility.toLowerCase()}</span>
                <span className="rounded-full border border-[#34445A] bg-[#111F33] px-2.5 py-1 text-xs text-[#B8C5D8]">{repository.indexingStatus.toLowerCase()}</span>
                <Link href={`/workspaces/${workspaceId}/repositories/${repository.id}`} className="rounded-lg border border-[#34445A] px-3 py-1.5 text-xs font-medium text-[#D7E2F3] transition hover:border-[#7DD3FC] hover:text-[#7DD3FC]">Manage</Link>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!canManageRepositories ? (
        <p className="mt-4 text-xs text-[#8191A8]">Your {userRole.toLowerCase()} role can view repositories. Owners and admins can add or import sources.</p>
      ) : null}
    </section>
  );
}
