"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Clock3,
  Database,
  GitBranch,
  History,
  Network,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type {
  IndexingStatus,
  RepositoryProvider,
  RepositoryVisibility,
  WorkspaceRole,
} from "@/generated/prisma/enums";

export interface SerializedRepositoryDetail {
  id: string;
  workspaceId: string;
  provider: RepositoryProvider;
  externalId: string | null;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  visibility: RepositoryVisibility;
  indexingStatus: IndexingStatus;
  currentRevisionId: string | null;
  lastIndexedAt: string | null;
  currentRevision: {
    id: string;
    commitSha: string;
    branch: string | null;
    indexingStatus: IndexingStatus;
    indexedAt: string | null;
  } | null;
  revisionCount: number;
  graphNodeCount: number;
  graphEdgeCount: number;
  investigationCount: number;
  createdAt: string;
  updatedAt: string;
}

interface RepositoryRevisionView {
  readonly id: string;
  readonly commitSha: string;
  readonly branch: string | null;
  readonly message: string | null;
  readonly authorName: string | null;
  readonly committedAt: string | null;
  readonly indexingStatus: IndexingStatus;
  readonly indexedAt: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly changeCounts: {
    readonly added: number;
    readonly modified: number;
    readonly deleted: number;
    readonly total: number;
  };
  readonly snapshot: {
    readonly id: string;
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly createdAt: string;
  } | null;
}

interface RevisionPage {
  readonly revisions: readonly RepositoryRevisionView[];
  readonly pagination: {
    readonly page: number;
    readonly perPage: number;
    readonly totalCount: number;
    readonly totalPages: number;
    readonly hasNextPage: boolean;
  };
}

interface RepositoryDetailClientProps {
  userRole: WorkspaceRole;
  initialRepository: SerializedRepositoryDetail;
}

type RepositoryAction = "sync" | "index" | "recover" | null;

function apiErrorMessage(payload: unknown, fallback: string): string {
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

function formatDate(value: string | null): string {
  if (!value) return "Not indexed yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return `${date.toLocaleString("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;
}

function statusClasses(status: IndexingStatus): string {
  if (status === "READY") return "border-emerald-500/30 bg-emerald-950/40 text-emerald-200";
  if (status === "INDEXING") return "border-sky-500/30 bg-sky-950/40 text-sky-200";
  if (status === "FAILED") return "border-rose-500/30 bg-rose-950/40 text-rose-200";
  return "border-[#34445A] bg-[#111F33] text-[#B8C5D8]";
}

export function RepositoryDetailClient({
  userRole,
  initialRepository,
}: RepositoryDetailClientProps) {
  const router = useRouter();
  const [repository, setRepository] = useState(initialRepository);
  const [owner, setOwner] = useState(initialRepository.owner);
  const [name, setName] = useState(initialRepository.name);
  const [defaultBranch, setDefaultBranch] = useState(initialRepository.defaultBranch);
  const [visibility, setVisibility] = useState<RepositoryVisibility>(initialRepository.visibility);
  const [isSaving, setIsSaving] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [action, setAction] = useState<RepositoryAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showRevisions, setShowRevisions] = useState(false);
  const [revisionPage, setRevisionPage] = useState<RevisionPage | null>(null);
  const [revisionPageNumber, setRevisionPageNumber] = useState(1);
  const [isLoadingRevisions, setIsLoadingRevisions] = useState(false);
  const [revisionError, setRevisionError] = useState<string | null>(null);

  const canManage = userRole === "OWNER" || userRole === "ADMIN";
  const basePath = `/api/workspaces/${repository.workspaceId}/repositories/${repository.id}`;
  const isBusy = action !== null || isSaving || isDeleting;

  async function loadRevisions(page: number): Promise<void> {
    setIsLoadingRevisions(true);
    setRevisionError(null);
    try {
      const response = await fetch(`${basePath}/revisions?page=${page}&perPage=10`, {
        method: "GET",
        cache: "no-store",
      });
      const payload = (await response.json()) as RevisionPage;
      if (!response.ok || !payload.revisions || !payload.pagination) {
        setRevisionError(apiErrorMessage(payload, "Unable to load revision history."));
        return;
      }
      setRevisionPage(payload);
      setRevisionPageNumber(payload.pagination.page);
    } catch {
      setRevisionError("Network error while loading revision history.");
    } finally {
      setIsLoadingRevisions(false);
    }
  }

  async function refreshRepositoryData(): Promise<void> {
    try {
      const response = await fetch(basePath, { method: "GET", cache: "no-store" });
      const payload = (await response.json()) as { repository?: SerializedRepositoryDetail };
      if (response.ok && payload.repository) {
        setRepository(payload.repository);
      }
    } catch {
      // Keep the action error visible if the refresh request also fails.
    }
  }

  async function handleRepositoryAction(nextAction: Exclude<RepositoryAction, null>): Promise<void> {
    setError(null);
    setSuccess(null);
    setAction(nextAction);
    try {
      if (nextAction === "sync") {
        const response = await fetch(`${basePath}/sync`, { method: "POST" });
        const payload = (await response.json()) as { repository?: SerializedRepositoryDetail };
        if (!response.ok || !payload.repository) {
          setError(apiErrorMessage(payload, "Unable to sync repository metadata from GitHub."));
          return;
        }
        setRepository(payload.repository);
        setOwner(payload.repository.owner);
        setName(payload.repository.name);
        setDefaultBranch(payload.repository.defaultBranch);
        setVisibility(payload.repository.visibility);
        setSuccess("Repository metadata synced from GitHub.");
      } else if (nextAction === "index") {
        const response = await fetch(`${basePath}/index`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ref: repository.defaultBranch }),
        });
        const payload = (await response.json()) as {
          indexing?: {
            status: "INDEXED" | "UNCHANGED";
            revision: { id: string; commitSha: string; branch: string | null; indexingStatus: IndexingStatus; indexedAt: string | null };
            diffSummary: { totalChanges: number };
            snapshot: { nodeCount: number; edgeCount: number } | null;
            discoveredFileCount: number;
            diagnosticCount: number;
          };
        };
        if (!response.ok || !payload.indexing) {
          setError(apiErrorMessage(payload, "Unable to index this repository."));
          await refreshRepositoryData();
          return;
        }
        const result = payload.indexing;
        setRepository((previous) => ({
          ...previous,
          indexingStatus: "READY",
          currentRevisionId: result.revision.id,
          lastIndexedAt: result.revision.indexedAt,
          currentRevision: {
            id: result.revision.id,
            commitSha: result.revision.commitSha,
            branch: result.revision.branch,
            indexingStatus: result.revision.indexingStatus,
            indexedAt: result.revision.indexedAt,
          },
          revisionCount: previous.revisionCount + (result.status === "INDEXED" ? 1 : 0),
          graphNodeCount: result.snapshot?.nodeCount ?? previous.graphNodeCount,
          graphEdgeCount: result.snapshot?.edgeCount ?? previous.graphEdgeCount,
        }));
        setSuccess(
          result.status === "UNCHANGED"
            ? `Already current at ${result.revision.commitSha.slice(0, 7)}.`
            : `Indexed ${result.discoveredFileCount.toLocaleString()} files with ${result.diffSummary.totalChanges.toLocaleString()} graph changes${result.diagnosticCount ? ` and ${result.diagnosticCount} diagnostics` : ""}.`,
        );
        if (revisionPage) void loadRevisions(1);
      } else {
        const response = await fetch(`${basePath}/index/recover`, { method: "POST" });
        const payload = (await response.json()) as {
          recovery?: { indexingStatus: IndexingStatus; recoveredAt: string };
        };
        if (!response.ok || !payload.recovery) {
          setError(apiErrorMessage(payload, "Unable to recover the indexing lock."));
          await refreshRepositoryData();
          return;
        }
        setRepository((previous) => ({
          ...previous,
          indexingStatus: payload.recovery!.indexingStatus,
        }));
        setSuccess("The stale indexing lock was recovered. You can start indexing again.");
      }
      router.refresh();
    } catch {
      setError(`Network error while trying to ${nextAction} this repository.`);
    } finally {
      setAction(null);
    }
  }

  async function handleUpdate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setIsSaving(true);
    try {
      const response = await fetch(basePath, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner: owner.trim(),
          name: name.trim(),
          defaultBranch: defaultBranch.trim(),
          visibility,
        }),
      });
      const payload = (await response.json()) as { repository?: SerializedRepositoryDetail };
      if (!response.ok || !payload.repository) {
        setError(apiErrorMessage(payload, "Failed to update repository."));
        return;
      }
      setRepository(payload.repository);
      setOwner(payload.repository.owner);
      setName(payload.repository.name);
      setDefaultBranch(payload.repository.defaultBranch);
      setVisibility(payload.repository.visibility);
      setSuccess("Repository metadata updated.");
      router.refresh();
    } catch {
      setError("Network error while updating repository.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (deleteConfirmName !== repository.fullName) {
      setError(`Type “${repository.fullName}” to confirm repository removal.`);
      return;
    }
    setError(null);
    setSuccess(null);
    setIsDeleting(true);
    try {
      const response = await fetch(basePath, { method: "DELETE" });
      const payload = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(apiErrorMessage(payload, "Failed to remove repository."));
        return;
      }
      router.push(`/workspaces/${repository.workspaceId}`);
      router.refresh();
    } catch {
      setError("Network error while removing repository.");
    } finally {
      setIsDeleting(false);
    }
  }

  function toggleRevisions(): void {
    const nextVisible = !showRevisions;
    setShowRevisions(nextVisible);
    if (nextVisible && !revisionPage && !isLoadingRevisions) {
      void loadRevisions(1);
    }
  }

  return (
    <div className="space-y-6">
      {error ? <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">{error}</div> : null}
      {success ? <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">{success}</div> : null}

      <section className="rounded-2xl border border-[#26354A] bg-[#0B1628] p-5 shadow-xl shadow-black/10 sm:p-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#7DD3FC]">Repository detail</p>
            <h2 className="mt-1 break-words text-2xl font-semibold tracking-tight text-[#E2EAF8]">{repository.fullName}</h2>
            <p className="mt-2 text-sm text-[#A7B6CA]">{repository.provider} · default branch <code className="font-mono text-[#D7E2F3]">{repository.defaultBranch}</code></p>
          </div>
          <span className={`inline-flex w-fit items-center rounded-full border px-3 py-1.5 text-xs font-medium ${statusClasses(repository.indexingStatus)}`}>
            {repository.indexingStatus === "INDEXING" ? <RefreshCw className="mr-1.5 h-3 w-3 animate-spin" /> : null}
            {repository.indexingStatus.toLowerCase()}
          </span>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-[#26354A] bg-[#111F33] p-4">
            <div className="flex items-center gap-2 text-xs text-[#93A2B7]"><History className="h-4 w-4 text-[#7DD3FC]" /> Revisions</div>
            <p className="mt-2 text-2xl font-semibold text-[#E2EAF8]">{repository.revisionCount}</p>
          </div>
          <div className="rounded-xl border border-[#26354A] bg-[#111F33] p-4">
            <div className="flex items-center gap-2 text-xs text-[#93A2B7]"><Network className="h-4 w-4 text-[#7DD3FC]" /> Graph nodes</div>
            <p className="mt-2 text-2xl font-semibold text-[#E2EAF8]">{repository.graphNodeCount.toLocaleString()}</p>
          </div>
          <div className="rounded-xl border border-[#26354A] bg-[#111F33] p-4">
            <div className="flex items-center gap-2 text-xs text-[#93A2B7]"><GitBranch className="h-4 w-4 text-[#7DD3FC]" /> Graph edges</div>
            <p className="mt-2 text-2xl font-semibold text-[#E2EAF8]">{repository.graphEdgeCount.toLocaleString()}</p>
          </div>
          <div className="rounded-xl border border-[#26354A] bg-[#111F33] p-4">
            <div className="flex items-center gap-2 text-xs text-[#93A2B7]"><Database className="h-4 w-4 text-[#7DD3FC]" /> Investigations</div>
            <p className="mt-2 text-2xl font-semibold text-[#E2EAF8]">{repository.investigationCount}</p>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2 rounded-xl border border-[#26354A] bg-[#081426] p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-[#A7B6CA]">
            <Clock3 className="h-4 w-4 shrink-0 text-[#7DD3FC]" />
            <span>Last indexed: {formatDate(repository.lastIndexedAt)}</span>
          </div>
          <p className="font-mono text-xs text-[#93A2B7]">
            Current commit: {repository.currentRevision?.commitSha.slice(0, 12) ?? "—"}
          </p>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {canManage ? (
            <>
              <button
                type="button"
                onClick={() => void handleRepositoryAction("sync")}
                disabled={isBusy || repository.provider !== "GITHUB"}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#34445A] bg-[#111F33] px-4 py-2 text-sm font-medium text-[#D7E2F3] transition hover:border-[#5A718F] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${action === "sync" ? "animate-spin" : ""}`} />
                {action === "sync" ? "Syncing…" : "Sync from GitHub"}
              </button>
              <button
                type="button"
                onClick={() => void handleRepositoryAction("index")}
                disabled={isBusy || repository.provider !== "GITHUB" || repository.indexingStatus === "INDEXING"}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#38BDF8] px-4 py-2 text-sm font-semibold text-[#062033] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {action === "index" ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                {action === "index" ? "Indexing…" : "Index repository"}
              </button>
              {repository.indexingStatus === "INDEXING" ? (
                <button
                  type="button"
                  onClick={() => void handleRepositoryAction("recover")}
                  disabled={isBusy}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-950/25 px-4 py-2 text-sm font-medium text-amber-100 transition hover:border-amber-400/50 disabled:opacity-50"
                >
                  {action === "recover" ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ShieldAlert className="h-4 w-4" />}
                  {action === "recover" ? "Checking lock…" : "Recover stale lock"}
                </button>
              ) : null}
            </>
          ) : (
            <p className="inline-flex items-center gap-2 rounded-lg border border-[#26354A] bg-[#081426] px-3 py-2 text-xs text-[#93A2B7]">
              <ShieldAlert className="h-4 w-4" /> Your {userRole.toLowerCase()} role can view this repository. Owners and admins can sync and index it.
            </p>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-[#26354A] bg-[#0B1628] p-5 shadow-xl shadow-black/10 sm:p-7">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#7DD3FC]">Source control</p>
            <h2 className="mt-1 text-lg font-semibold text-[#E2EAF8]">Repository metadata</h2>
            <p className="mt-1 text-sm text-[#A7B6CA]">Review the connection details and default branch used for indexing.</p>
          </div>
          <span className="rounded-full border border-[#34445A] bg-[#111F33] px-3 py-1 text-xs text-[#B8C5D8]">{repository.visibility.toLowerCase()}</span>
        </div>
        <form onSubmit={handleUpdate} className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="repo-detail-owner" className="block text-sm font-medium text-[#B8C5D8]">Owner / Organization</label>
            <input id="repo-detail-owner" type="text" required value={owner} onChange={(event) => setOwner(event.target.value)} disabled={!canManage || isSaving} className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#081426] px-3.5 py-2.5 text-sm text-[#E2EAF8] focus:border-[#38BDF8] focus:outline-none disabled:opacity-60" />
          </div>
          <div>
            <label htmlFor="repo-detail-name" className="block text-sm font-medium text-[#B8C5D8]">Repository name</label>
            <input id="repo-detail-name" type="text" required value={name} onChange={(event) => setName(event.target.value)} disabled={!canManage || isSaving} className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#081426] px-3.5 py-2.5 text-sm text-[#E2EAF8] focus:border-[#38BDF8] focus:outline-none disabled:opacity-60" />
          </div>
          <div>
            <label htmlFor="repo-detail-branch" className="block text-sm font-medium text-[#B8C5D8]">Default branch</label>
            <input id="repo-detail-branch" type="text" required value={defaultBranch} onChange={(event) => setDefaultBranch(event.target.value)} disabled={!canManage || isSaving} className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#081426] px-3.5 py-2.5 font-mono text-sm text-[#E2EAF8] focus:border-[#38BDF8] focus:outline-none disabled:opacity-60" />
          </div>
          <div>
            <label htmlFor="repo-detail-visibility" className="block text-sm font-medium text-[#B8C5D8]">Visibility</label>
            <select id="repo-detail-visibility" value={visibility} onChange={(event) => setVisibility(event.target.value as RepositoryVisibility)} disabled={!canManage || isSaving} className="mt-1.5 block w-full rounded-lg border border-[#34445A] bg-[#081426] px-3.5 py-2.5 text-sm text-[#E2EAF8] focus:border-[#38BDF8] focus:outline-none disabled:opacity-60">
              <option value="PRIVATE">Private</option>
              <option value="PUBLIC">Public</option>
              <option value="INTERNAL">Internal</option>
            </select>
          </div>
          {canManage ? (
            <div className="sm:col-span-2">
              <button type="submit" disabled={isBusy} className="rounded-lg border border-[#34445A] bg-[#111F33] px-4 py-2.5 text-sm font-medium text-[#D7E2F3] transition hover:border-[#5A718F] disabled:opacity-60">
                {isSaving ? "Saving…" : "Save metadata"}
              </button>
            </div>
          ) : null}
        </form>
      </section>

      <section className="overflow-hidden rounded-2xl border border-[#26354A] bg-[#0B1628] shadow-xl shadow-black/10">
        <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-7">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.16em] text-[#7DD3FC]">Change history</p>
            <h2 className="mt-1 text-lg font-semibold text-[#E2EAF8]">Revision history</h2>
            <p className="mt-1 text-sm text-[#A7B6CA]">Indexed commits, graph changes, and snapshot statistics.</p>
          </div>
          <button type="button" onClick={toggleRevisions} className="inline-flex min-h-9 items-center gap-2 self-start rounded-lg border border-[#34445A] bg-[#111F33] px-3.5 py-2 text-sm font-medium text-[#D7E2F3] transition hover:border-[#5A718F] sm:self-auto">
            <History className="h-4 w-4" /> {showRevisions ? "Hide history" : "Load history"}
          </button>
        </div>
        {showRevisions ? (
          <div className="border-t border-[#26354A] px-5 pb-5 sm:px-7 sm:pb-7">
            {revisionError ? <div role="alert" className="mt-4 rounded-lg border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">{revisionError}</div> : null}
            {isLoadingRevisions ? (
              <div role="status" className="mt-4 flex items-center gap-2 text-sm text-[#A7B6CA]"><RefreshCw className="h-4 w-4 animate-spin text-[#7DD3FC]" /> Loading revision history…</div>
            ) : revisionPage ? revisionPage.revisions.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-[#34445A] p-6 text-center text-sm text-[#93A2B7]">No revisions have been indexed yet.</div>
            ) : (
              <>
                <ul className="divide-y divide-[#26354A]">
                  {revisionPage.revisions.map((revision) => (
                    <li key={revision.id} className="py-4 first:pt-5">
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="rounded bg-[#111F33] px-2 py-1 font-mono text-xs text-[#7DD3FC]">{revision.commitSha.slice(0, 10)}</code>
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] ${statusClasses(revision.indexingStatus)}`}>{revision.indexingStatus.toLowerCase()}</span>
                            {revision.branch ? <span className="font-mono text-xs text-[#93A2B7]">{revision.branch}</span> : null}
                          </div>
                          <p className="mt-2 text-sm font-medium text-[#D7E2F3]">{revision.message || "No commit message"}</p>
                          <p className="mt-1 text-xs text-[#93A2B7]">{revision.authorName || "Unknown author"} · indexed {formatDate(revision.indexedAt)}</p>
                          {revision.errorMessage ? <p className="mt-2 text-xs text-rose-200">{revision.errorMessage}</p> : null}
                        </div>
                        <div className="flex flex-wrap gap-2 text-xs text-[#B8C5D8]">
                          <span className="rounded-md border border-[#34445A] bg-[#111F33] px-2.5 py-1.5">+{revision.changeCounts.added} added</span>
                          <span className="rounded-md border border-[#34445A] bg-[#111F33] px-2.5 py-1.5">~{revision.changeCounts.modified} changed</span>
                          <span className="rounded-md border border-[#34445A] bg-[#111F33] px-2.5 py-1.5">−{revision.changeCounts.deleted} removed</span>
                          {revision.snapshot ? <span className="inline-flex items-center gap-1.5 rounded-md border border-[#34445A] bg-[#111F33] px-2.5 py-1.5"><CheckCircle2 className="h-3.5 w-3.5 text-[#2DD4BF]" /> {revision.snapshot.nodeCount} nodes · {revision.snapshot.edgeCount} edges</span> : null}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center justify-between border-t border-[#26354A] pt-3 text-xs text-[#93A2B7]">
                  <span>{revisionPage.pagination.totalCount} {revisionPage.pagination.totalCount === 1 ? "revision" : "revisions"} · Page {revisionPage.pagination.page} of {revisionPage.pagination.totalPages}</span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => void loadRevisions(revisionPageNumber - 1)} disabled={revisionPageNumber <= 1 || isLoadingRevisions} className="rounded-md border border-[#34445A] px-3 py-1.5 text-[#B8C5D8] hover:border-[#5A718F] disabled:opacity-40">Previous</button>
                    <button type="button" onClick={() => void loadRevisions(revisionPageNumber + 1)} disabled={!revisionPage.pagination.hasNextPage || isLoadingRevisions} className="rounded-md border border-[#34445A] px-3 py-1.5 text-[#B8C5D8] hover:border-[#5A718F] disabled:opacity-40">Next</button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      {canManage ? (
        <section className="rounded-2xl border border-rose-500/25 bg-[#0B1628] p-5 sm:p-7">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-rose-950/50 text-rose-300"><Trash2 className="h-4 w-4" /></span>
            <div>
              <h2 className="text-base font-semibold text-rose-200">Remove repository</h2>
              <p className="mt-1 text-sm leading-6 text-[#A7B6CA]">Removes this repository and its indexed graph, revisions, and investigations from the workspace. Type <code className="font-mono text-[#D7E2F3]">{repository.fullName}</code> to confirm.</p>
            </div>
          </div>
          <form onSubmit={handleDelete} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <input type="text" aria-label="Confirm repository full name" value={deleteConfirmName} onChange={(event) => setDeleteConfirmName(event.target.value)} disabled={isDeleting} placeholder={repository.fullName} className="block w-full max-w-md rounded-lg border border-[#34445A] bg-[#081426] px-3 py-2.5 font-mono text-sm text-[#E2EAF8] placeholder:text-[#718198] focus:border-rose-400 focus:outline-none" />
            <button type="submit" disabled={isDeleting || isBusy || deleteConfirmName !== repository.fullName} className="inline-flex min-h-10 items-center justify-center rounded-lg bg-rose-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-600 disabled:cursor-not-allowed disabled:opacity-50">
              {isDeleting ? "Removing…" : "Remove repository"}
            </button>
          </form>
        </section>
      ) : null}
    </div>
  );
}
