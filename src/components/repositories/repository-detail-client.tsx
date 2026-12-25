"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Blocks,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  History,
  Link2,
  Lock,
  Menu,
  MoreHorizontal,
  Play,
  RefreshCw,
  Rocket,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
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
import { formatTruncationNotice } from "@/lib/repositories/async-index-response";
import type {
  IndexingStatus,
  RepositoryIndexJobKind,
  RepositoryIndexJobPhase,
  RepositoryIndexJobStatus,
  RepositoryProvider,
  RepositoryVisibility,
  WorkspaceRole,
} from "@/generated/prisma/enums";

export interface RepositoryDetailJobView {
  readonly id: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly kind: RepositoryIndexJobKind;
  readonly status: RepositoryIndexJobStatus;
  readonly phase: RepositoryIndexJobPhase;
  readonly requestedRef: string | null;
  readonly totalFiles: number | null;
  readonly processedFiles: number;
  readonly skippedFilesCount: number;
  readonly truncated: boolean;
  readonly commitSha: string | null;
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly cancelRequestedAt: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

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
  indexingError: string | null;
  indexTruncated: boolean;
  indexTruncationReason?: "max_files_reached" | "max_total_bytes_reached" | null;
  currentRevisionId: string | null;
  lastIndexedAt: string | null;
  latestJob?: RepositoryDetailJobView | null;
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

export interface WorkspaceSidebarRepository {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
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
  readonly user: DashboardUser;
  readonly workspaces: readonly DashboardWorkspaceLink[];
  readonly workspaceName: string;
  readonly workspaceRepositories: readonly WorkspaceSidebarRepository[];
  readonly githubConnected: boolean;
  readonly fontClassName: string;
  readonly userRole: WorkspaceRole;
  readonly initialRepository: SerializedRepositoryDetail;
}

type RepositoryAction = "sync" | "index" | "recover" | "cancel" | null;

function formatJobPhaseLabel(phase: RepositoryIndexJobPhase): string {
  switch (phase) {
    case "QUEUED":
      return "Queued";
    case "VALIDATING":
      return "Validating access";
    case "CLONING":
      return "Cloning repository";
    case "DISCOVERING":
      return "Discovering source files";
    case "PARSING":
      return "Parsing AST & graph";
    case "PERSISTING":
      return "Persisting snapshot";
    case "COMPLETED":
      return "Completed";
    case "FAILED":
      return "Failed";
    case "CANCELLED":
      return "Cancelled";
  }
}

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

function formatShortDate(value: string | null): string {
  if (!value) return "Never";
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

function GitHubMark({ className = "h-5 w-5" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function RepositoryDetailClient({
  user,
  workspaces,
  workspaceName,
  workspaceRepositories,
  githubConnected,
  fontClassName,
  userRole,
  initialRepository,
}: RepositoryDetailClientProps) {
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const [repository, setRepository] = useState(initialRepository);
  const [activeJob, setActiveJob] = useState<RepositoryDetailJobView | null>(
    initialRepository.latestJob ?? null,
  );
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [action, setAction] = useState<RepositoryAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [showManagePanel, setShowManagePanel] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement>(null);

  const [showRevisions, setShowRevisions] = useState(false);
  const [revisionPage, setRevisionPage] = useState<RevisionPage | null>(null);
  const [revisionPageNumber, setRevisionPageNumber] = useState(1);
  const [isLoadingRevisions, setIsLoadingRevisions] = useState(false);
  const [revisionError, setRevisionError] = useState<string | null>(null);

  const canManage = userRole === "OWNER" || userRole === "ADMIN";
  const basePath = `/api/workspaces/${repository.workspaceId}/repositories/${repository.id}`;
  const isBusy = action !== null || isDeleting;
  const isJobActive =
    activeJob !== null &&
    (activeJob.status === "PENDING" || activeJob.status === "PROCESSING");
  const isIndexing =
    repository.indexingStatus === "INDEXING" || isJobActive;
  const isIndexed =
    repository.indexingStatus === "READY" || repository.currentRevision !== null;

  useEffect(() => {
    if (!actionsMenuOpen) return;
    function handlePointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !actionsMenuRef.current?.contains(event.target)
      ) {
        setActionsMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setActionsMenuOpen(false);
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [actionsMenuOpen]);

  useEffect(() => {
    if (!isIndexing) return;
    const jobId = activeJob?.id;
    const pollUrl = jobId ? `${basePath}/jobs/${jobId}` : basePath;
    const timer = window.setInterval(() => {
      void fetch(pollUrl, { method: "GET", cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then(
          (
            payload: {
              job?: RepositoryDetailJobView;
              repository?: SerializedRepositoryDetail;
            } | null,
          ) => {
            if (payload?.job) {
              setActiveJob(payload.job);
              if (
                payload.job.status !== "PENDING" &&
                payload.job.status !== "PROCESSING"
              ) {
                void fetch(basePath, { method: "GET", cache: "no-store" })
                  .then((res) => (res.ok ? res.json() : null))
                  .then(
                    (repoPayload: { repository?: SerializedRepositoryDetail } | null) => {
                      if (repoPayload?.repository) {
                        setRepository(repoPayload.repository);
                        if (repoPayload.repository.latestJob) {
                          setActiveJob(repoPayload.repository.latestJob);
                        }
                      }
                      router.refresh();
                    },
                  )
                  .catch(() => {});
              }
            } else if (payload?.repository) {
              setRepository(payload.repository);
              if (payload.repository.latestJob) {
                setActiveJob(payload.repository.latestJob);
              }
              if (payload.repository.indexingStatus !== "INDEXING") {
                router.refresh();
              }
            }
          },
        )
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeJob?.id, basePath, isIndexing, router]);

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
        setRevisionError(
          apiErrorMessage(payload, "Unable to load revision history."),
        );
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
      const payload = (await response.json()) as {
        repository?: SerializedRepositoryDetail;
      };
      if (response.ok && payload.repository) {
        setRepository(payload.repository);
      }
    } catch {
      // Keep the action error visible if the refresh request also fails.
    }
  }

  async function handleRepositoryAction(
    nextAction: Exclude<RepositoryAction, null>,
  ): Promise<void> {
    setError(null);
    setSuccess(null);
    setActionsMenuOpen(false);
    setAction(nextAction);
    try {
      if (nextAction === "sync") {
        const response = await fetch(`${basePath}/sync`, { method: "POST" });
        const payload = (await response.json()) as {
          repository?: SerializedRepositoryDetail;
        };
        if (!response.ok || !payload.repository) {
          setError(
            apiErrorMessage(
              payload,
              "Unable to sync repository metadata from GitHub.",
            ),
          );
          return;
        }
        setRepository(payload.repository);
        setSuccess("Repository metadata synced from GitHub.");
      } else if (nextAction === "index") {
        const response = await fetch(`${basePath}/index`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const payload = (await response.json()) as {
          job?: RepositoryDetailJobView;
          deduplicated?: boolean;
          indexing?: {
            status: "INDEXED" | "UNCHANGED";
            revision: {
              id: string;
              commitSha: string;
              branch: string | null;
              indexingStatus: IndexingStatus;
              indexedAt: string | null;
            };
            diffSummary: { totalChanges: number };
            snapshot: { nodeCount: number; edgeCount: number } | null;
            discoveredFileCount: number;
            diagnosticCount: number;
            truncated?: boolean;
          };
        };
        if (!response.ok || (!payload.job && !payload.indexing)) {
          setError(apiErrorMessage(payload, "Unable to queue repository ingestion."));
          await refreshRepositoryData();
          return;
        }
        if (payload.job) {
          setActiveJob(payload.job);
          setRepository((previous) => ({
            ...previous,
            indexingStatus:
              payload.job!.status === "PROCESSING"
                ? "INDEXING"
                : previous.indexingStatus,
            latestJob: payload.job!,
          }));
          setSuccess(
            payload.deduplicated
              ? "An ingestion job is already active for this repository."
              : "Repository ingestion queued.",
          );
          return;
        }
        const result = payload.indexing!;
        setRepository((previous) => ({
          ...previous,
          indexingStatus: "READY",
          indexingError: null,
          indexTruncated: Boolean(result.truncated),
          currentRevisionId: result.revision.id,
          lastIndexedAt: result.revision.indexedAt,
          currentRevision: {
            id: result.revision.id,
            commitSha: result.revision.commitSha,
            branch: result.revision.branch,
            indexingStatus: result.revision.indexingStatus,
            indexedAt: result.revision.indexedAt,
          },
          revisionCount:
            previous.revisionCount + (result.status === "INDEXED" ? 1 : 0),
          graphNodeCount: result.snapshot?.nodeCount ?? previous.graphNodeCount,
          graphEdgeCount: result.snapshot?.edgeCount ?? previous.graphEdgeCount,
        }));
        setSuccess(
          result.status === "UNCHANGED"
            ? `Already current at ${result.revision.commitSha.slice(0, 7)}.`
            : `Indexed ${result.discoveredFileCount.toLocaleString()} files${
                result.truncated ? " (truncated at file limit)" : ""
              } with ${result.diffSummary.totalChanges.toLocaleString()} graph changes${
                result.diagnosticCount
                  ? ` and ${result.diagnosticCount} diagnostics`
                  : ""
              }.`,
        );
        if (revisionPage) void loadRevisions(1);
      } else if (nextAction === "cancel") {
        if (!activeJob) return;
        const response = await fetch(`${basePath}/jobs/${activeJob.id}/cancel`, {
          method: "POST",
        });
        const payload = (await response.json()) as {
          job?: RepositoryDetailJobView;
        };
        if (!response.ok || !payload.job) {
          setError(apiErrorMessage(payload, "Unable to cancel ingestion."));
          await refreshRepositoryData();
          return;
        }
        setActiveJob(payload.job);
        setSuccess(
          payload.job.status === "CANCELLED"
            ? "Repository ingestion cancelled."
            : "Cancellation requested. Stopping ingestion…",
        );
      } else {
        const response = await fetch(`${basePath}/index/recover`, {
          method: "POST",
        });
        const payload = (await response.json()) as {
          recovery?: { indexingStatus: IndexingStatus; recoveredAt: string };
        };
        if (!response.ok || !payload.recovery) {
          setError(
            apiErrorMessage(payload, "Unable to recover the indexing lock."),
          );
          await refreshRepositoryData();
          return;
        }
        setRepository((previous) => ({
          ...previous,
          indexingStatus: payload.recovery!.indexingStatus,
        }));
        setSuccess(
          "The stale indexing lock was recovered. You can start indexing again.",
        );
      }
      router.refresh();
    } catch {
      setError(`Network error while trying to ${nextAction} this repository.`);
    } finally {
      setAction(null);
    }
  }

  async function handleDelete(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setIsDeleting(true);
    try {
      const response = await fetch(basePath, { method: "DELETE" });
      const payload = (await response.json()) as { deleted?: boolean };
      if (!response.ok || !payload.deleted) {
        setError(apiErrorMessage(payload, "Failed to remove repository."));
        return;
      }
      router.push(
        `/dashboard/repositories?workspace=${encodeURIComponent(repository.workspaceId)}`,
      );
      router.refresh();
    } catch {
      setError("Network error while removing repository.");
    } finally {
      setIsDeleting(false);
    }
  }

  const sidebarRepos = useMemo(
    () =>
      workspaceRepositories.map((item) => ({
        id: item.id,
        fullName: item.fullName,
      })),
    [workspaceRepositories],
  );

  const searchRepositories = useMemo<DashboardSearchRepository[]>(
    () =>
      workspaceRepositories.map((item) => ({
        id: item.id,
        owner: item.owner,
        name: item.name,
        fullName: item.fullName,
        branch: item.defaultBranch,
        commit:
          item.id === repository.id
            ? repository.currentRevision?.commitSha ?? null
            : null,
        files: null,
      })),
    [repository.currentRevision?.commitSha, repository.id, workspaceRepositories],
  );

  const architectureHref = `/dashboard/architecture?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.id)}`;
  const searchHref = `/dashboard/search?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.id)}`;
  const investigationsHref = `/dashboard/investigations?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.id)}`;
  const evolutionHref = `/dashboard/evolution?workspace=${encodeURIComponent(repository.workspaceId)}&repo=${encodeURIComponent(repository.id)}`;

  const statusMeta = useMemo(() => {
    if (isIndexing) {
      const phaseLabel = activeJob
        ? formatJobPhaseLabel(activeJob.phase)
        : "Indexing";
      const fileProgress = activeJob
        ? activeJob.totalFiles !== null
          ? `${activeJob.processedFiles.toLocaleString()} / ${activeJob.totalFiles.toLocaleString()} files`
          : activeJob.processedFiles > 0
            ? `${activeJob.processedFiles.toLocaleString()} files processed`
            : null
        : null;
      const isQueued = activeJob?.status === "PENDING";
      return {
        pill: isQueued ? "Queued" : phaseLabel,
        title: isQueued
          ? `Ingestion queued for ${repository.defaultBranch}`
          : `Ingesting source tree on ${repository.defaultBranch}…`,
        desc: activeJob?.cancelRequestedAt
          ? "Cancellation requested. Cleaning up temporary checkout and restoring repository state…"
          : `${phaseLabel}${fileProgress ? ` · ${fileProgress}` : ""}${
              activeJob && activeJob.skippedFilesCount > 0
                ? ` (${activeJob.skippedFilesCount.toLocaleString()} skipped)`
                : ""
            }. Intelligence modules will unlock when complete.`,
        badgeClass: "border-[#c7cbf7] bg-[#eef0ff] text-[#2a2fc9]",
        statusLabel: isQueued ? "Queued" : "In progress",
        statusColor: "text-[#2a2fc9]",
        headerLabel: isQueued ? "Queued…" : "Ingesting…",
        ctaLabel: null,
        intelBadge: isQueued ? "Queued" : "Indexing…",
        intelHint: fileProgress
          ? `${phaseLabel} (${fileProgress})…`
          : "Indexing repository structure and symbols…",
      };
    }
    if (
      activeJob?.status === "CANCELLED" &&
      repository.indexingStatus !== "READY"
    ) {
      return {
        pill: "Ingestion cancelled",
        title: "Repository ingestion was cancelled",
        desc: `Ingestion on ${repository.defaultBranch} was cancelled before completion. You can start ingestion again whenever ready.`,
        badgeClass: "border-[#e5e3ee] bg-[#f0eff6] text-[#5d5c70]",
        statusLabel: "Cancelled",
        statusColor: "text-[#5d5c70]",
        headerLabel: "Start ingestion",
        ctaLabel: "Start ingestion",
        intelBadge: repository.currentRevision ? "Stale index" : "Awaiting ingestion",
        intelHint: repository.currentRevision
          ? `Showing intelligence from ${repository.currentRevision.commitSha.slice(0, 7)}`
          : "Unlocks once initial ingestion completes",
      };
    }
    if (repository.indexingStatus === "FAILED") {
      return {
        pill: "Ingestion failed",
        title: repository.currentRevision
          ? `Ingestion failed on revision ${repository.currentRevision.commitSha.slice(0, 7)}`
          : "Ingestion failed",
        desc:
          repository.indexingError ??
          "Unable to complete source tree analysis. Verify repository access and retry ingestion.",
        badgeClass: "border-[#fecaca] bg-[#fef2f2] text-[#991b1b]",
        statusLabel: "Failed",
        statusColor: "text-[#ba1a1a]",
        headerLabel: "Retry ingestion",
        ctaLabel: "Retry ingestion",
        intelBadge: repository.currentRevision ? "Stale index" : "Unavailable",
        intelHint: repository.currentRevision
          ? `Showing intelligence from ${repository.currentRevision.commitSha.slice(0, 7)}; retry ingestion to update`
          : "Resolve ingestion error to unlock intelligence modules",
      };
    }
    if (repository.indexingStatus === "READY") {
      const shortSha = repository.currentRevision?.commitSha.slice(0, 7) ?? "HEAD";
      const fileCountSummary =
        activeJob && activeJob.status === "COMPLETED"
          ? ` ${activeJob.processedFiles.toLocaleString()} files indexed${
              activeJob.skippedFilesCount > 0
                ? `, ${activeJob.skippedFilesCount.toLocaleString()} files skipped`
                : ""
            }.`
          : "";
      return {
        pill: "Successfully indexed",
        title: "Codebase intelligence is ready",
        desc: `Revision ${shortSha} on ${repository.currentRevision?.branch ?? repository.defaultBranch} is indexed.${fileCountSummary} Explore architecture graphs, search symbols, run AI investigations, or inspect evolution.`,
        badgeClass: "border-[#a7f3d0] bg-[#ecfdf5] text-[#065f46]",
        statusLabel: "Indexed",
        statusColor: "text-[#065f46]",
        headerLabel: "Sync from GitHub",
        ctaLabel: "Sync from GitHub",
        intelBadge: "Ready",
        intelHint: `All intelligence modules are active on revision ${shortSha}`,
      };
    }
    return {
      pill: "Ready to ingest",
      title: "Repository connected and ready to ingest",
      desc: `Start ingestion to analyze the ${repository.defaultBranch} branch, extract architecture relationships, and enable code search and AI investigations.`,
      badgeClass: "border-[#c7cbf7] bg-[#eef0ff] text-[#2a2fc9]",
      statusLabel: "Ready to ingest",
      statusColor: "text-[#2a2fc9]",
      headerLabel: "Start ingestion",
      ctaLabel: "Start ingestion",
      intelBadge: "Awaiting ingestion",
      intelHint: "Unlocks once initial ingestion completes",
    };
  }, [activeJob, isIndexing, repository]);

  const activityEvents = useMemo(() => {
    const events: {
      id: string;
      title: string;
      detail: string;
      time: string;
      tone: "accent" | "ready" | "error" | "muted";
      icon: "commit" | "check" | "error" | "link";
    }[] = [];

    if (repository.indexingStatus === "FAILED") {
      events.push({
        id: "failed",
        title: "Ingestion failed",
        detail:
          repository.indexingError ??
          `Unable to index ${repository.defaultBranch}`,
        time: formatShortDate(repository.updatedAt),
        tone: "error",
        icon: "error",
      });
    }

    if (repository.currentRevision) {
      events.push({
        id: `rev-${repository.currentRevision.id}`,
        title:
          repository.currentRevision.indexingStatus === "READY"
            ? "Ingestion completed"
            : "Revision recorded",
        detail: `${repository.currentRevision.commitSha.slice(0, 7)} on ${repository.currentRevision.branch ?? repository.defaultBranch}`,
        time: formatShortDate(
          repository.currentRevision.indexedAt ?? repository.lastIndexedAt,
        ),
        tone:
          repository.currentRevision.indexingStatus === "READY"
            ? "ready"
            : "accent",
        icon:
          repository.currentRevision.indexingStatus === "READY"
            ? "check"
            : "commit",
      });
    }

    events.push({
      id: "connected",
      title: "Repository connected",
      detail: `${repository.fullName} imported via GitHub OAuth`,
      time: formatShortDate(repository.createdAt),
      tone: "muted",
      icon: "link",
    });

    return events;
  }, [repository]);

  const intelligenceCards = [
    {
      id: "architecture",
      title: "Architecture",
      description:
        "Explore the discovered structure of the codebase and relationships between components.",
      meta: "Module & dependency graph",
      href: architectureHref,
      icon: Blocks,
    },
    {
      id: "search",
      title: "Code Search",
      description: "Find functions, classes, files, and dependencies.",
      meta: "Symbol & AST index",
      href: searchHref,
      icon: Search,
    },
    {
      id: "investigations",
      title: "AI Investigations",
      description: "Ask evidence-backed questions about unfamiliar codebases.",
      meta: "Citation-grounded Q&A",
      href: investigationsHref,
      icon: Sparkles,
    },
    {
      id: "evolution",
      title: "Repository Evolution",
      description: "Understand how the codebase changes across revisions.",
      meta: "Revision & structural diffs",
      href: evolutionHref,
      icon: History,
    },
  ];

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

  function handleHeaderPrimaryClick() {
    if (!canManage || isBusy || isIndexing) return;
    if (repository.indexingStatus === "READY") {
      void handleRepositoryAction("sync");
    } else {
      void handleRepositoryAction("index");
    }
  }

  return (
    <div
      className={`dashboard-page min-h-screen bg-[#f7f7fa] text-[#14131f] ${fontClassName}`}
    >
      <DashboardSidebar
        user={user}
        repositories={sidebarRepos}
        selectedRepository={{ id: repository.id, fullName: repository.fullName }}
        workspaces={workspaces}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={architectureHref}
        investigationsHref={investigationsHref}
        evolutionHref={evolutionHref}
        activeItem="repositories"
        workspaceName={workspaceName}
        workspaceId={repository.workspaceId}
        isDemoWorkspace={false}
        onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(selected) => {
          router.push(
            `/workspaces/${encodeURIComponent(repository.workspaceId)}/repositories/${encodeURIComponent(selected.id)}`,
          );
        }}
      />

      <div
        className={`flex min-h-screen flex-col transition-[padding] duration-200 ${
          sidebarCollapsed ? "lg:pl-[76px]" : "lg:pl-[300px]"
        }`}
      >
        <DashboardHeader
          user={user}
          workspaceName={workspaceName}
          subBreadcrumb="Repositories"
          pageTitle={repository.fullName}
          compact
          compactSearch
          onOpenSearch={() => setSearchOpen(true)}
          mobileMenuButton={mobileMenu}
          notifications={[]}
        />

        <main className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col gap-4 px-4 py-6 sm:px-6 lg:px-8">
          <div>
            <Link
              href={`/dashboard/repositories?workspace=${encodeURIComponent(repository.workspaceId)}`}
              className="inline-flex items-center gap-1.5 rounded text-[12px] font-medium text-[#5d5c70] transition-colors hover:text-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca]"
            >
              <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
              Back to Repositories
            </Link>
          </div>

          {/* Repository Identity Header */}
          <section
            aria-label="Repository identity"
            className="flex flex-col justify-between gap-4 border-b border-[#e5e3ee] pb-4 md:flex-row md:items-center"
          >
            <div className="flex min-w-0 items-start gap-4 sm:items-center">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#e5e3ee] bg-white text-[#14131f]">
                <GitHubMark className="h-5 w-5" />
              </div>

              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate font-headline text-[20px] font-semibold leading-[28px] tracking-[-0.25px] text-[#14131f]">
                    {repository.owner} / {repository.name}
                  </h1>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#e5e3ee] bg-[#f0eff6] px-2 py-0.5 text-[12px] font-medium text-[#5d5c70]">
                    {repository.visibility === "PUBLIC" ? (
                      <Globe aria-hidden="true" className="h-3 w-3" />
                    ) : (
                      <Lock aria-hidden="true" className="h-3 w-3" />
                    )}
                    {repository.visibility === "PUBLIC"
                      ? "Public"
                      : repository.visibility === "INTERNAL"
                        ? "Internal"
                        : "Private"}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-medium ${
                      githubConnected
                        ? "border-[#a7f3d0] bg-[#ecfdf5] text-[#065f46]"
                        : "border-[#fde68a] bg-[#fffbeb] text-[#92400e]"
                    }`}
                  >
                    <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                    {githubConnected ? "Connected" : "GitHub disconnected"}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <a
                    href={`https://github.com/${repository.owner}/${repository.name}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-rt-mono text-[12px] font-medium text-[#5d5c70] transition-colors hover:text-[#2226ca]"
                  >
                    <span>
                      github.com/{repository.owner}/{repository.name}
                    </span>
                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </a>
                  <span className="inline-flex items-center gap-1 font-rt-mono text-[12px] font-medium text-[#5d5c70]">
                    <GitBranch aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{repository.defaultBranch}</span>
                  </span>
                </div>
              </div>
            </div>

            {canManage ? (
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleHeaderPrimaryClick}
                  disabled={isBusy || isIndexing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-[12px] font-medium text-[#14131f] transition-colors hover:border-[#727183] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isIndexing || action === "sync" || action === "index" ? (
                    <RefreshCw
                      aria-hidden="true"
                      className="h-4 w-4 animate-spin text-[#5d5c70]"
                    />
                  ) : repository.indexingStatus === "READY" ? (
                    <RefreshCw
                      aria-hidden="true"
                      className="h-4 w-4 text-[#5d5c70]"
                    />
                  ) : (
                    <Play
                      aria-hidden="true"
                      className="h-4 w-4 text-[#5d5c70]"
                    />
                  )}
                  <span>{statusMeta.headerLabel}</span>
                </button>

                <div ref={actionsMenuRef} className="relative">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={actionsMenuOpen}
                    aria-label="Repository actions"
                    onClick={() => setActionsMenuOpen((open) => !open)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-[#e5e3ee] bg-white text-[#5d5c70] transition-colors hover:border-[#727183] hover:text-[#14131f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca]"
                  >
                    <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
                  </button>

                  {actionsMenuOpen ? (
                    <div
                      role="menu"
                      className="absolute right-0 z-20 mt-1 w-52 rounded-xl border border-[#e5e3ee] bg-white py-1 shadow-lg"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={isBusy}
                        onClick={() => void handleRepositoryAction("sync")}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-[12px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] disabled:opacity-50"
                      >
                        <RefreshCw
                          aria-hidden="true"
                          className="h-4 w-4 text-[#5d5c70]"
                        />
                        <span>Sync from GitHub</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={isBusy || isIndexing}
                        onClick={() => void handleRepositoryAction("index")}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-[12px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] disabled:opacity-50"
                      >
                        <Play
                          aria-hidden="true"
                          className="h-4 w-4 text-[#5d5c70]"
                        />
                        <span>Re-index repository</span>
                      </button>
                      {isIndexing ? (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={isBusy}
                          onClick={() => void handleRepositoryAction("recover")}
                          className="flex w-full items-center gap-2 px-4 py-2 text-left text-[12px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] disabled:opacity-50"
                        >
                          <ShieldAlert
                            aria-hidden="true"
                            className="h-4 w-4 text-[#5d5c70]"
                          />
                          <span>Recover stale lock</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setShowManagePanel((current) => !current);
                        }}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-[12px] font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff]"
                      >
                        <Settings2
                          aria-hidden="true"
                          className="h-4 w-4 text-[#5d5c70]"
                        />
                        <span>Repository settings</span>
                      </button>
                      <div className="my-1 border-t border-[#e5e3ee]" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setShowManagePanel(true);
                        }}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-[12px] font-medium text-[#ba1a1a] transition-colors hover:bg-[#fff5f5]"
                      >
                        <Trash2 aria-hidden="true" className="h-4 w-4" />
                        <span>Remove repository</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#991b1b]"
            >
              <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          {success ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-[#a7f3d0] bg-[#ecfdf5] px-4 py-3 text-sm text-[#065f46]"
            >
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{success}</span>
            </div>
          ) : null}

          {repository.indexTruncated || activeJob?.truncated ? (
            <div
              role="status"
              className="rounded-xl border border-[#fde68a] bg-[#fffbeb] px-4 py-3 text-sm text-[#92400e]"
            >
              {formatTruncationNotice(
                Boolean(repository.indexTruncated || activeJob?.truncated),
                repository.indexTruncationReason ?? null,
              )}
            </div>
          ) : null}

          {/* Ingestion Status Banner */}
          <section aria-label="Ingestion status" className="flex flex-col gap-2">
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-[#e5e3ee] bg-white p-4 sm:flex-row sm:items-center">
              <div className="flex min-w-0 items-start gap-3">
                <div
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${statusMeta.badgeClass}`}
                >
                  {isIndexing ? (
                    <RefreshCw
                      aria-hidden="true"
                      className="h-4 w-4 animate-spin"
                    />
                  ) : repository.indexingStatus === "FAILED" ? (
                    <AlertCircle aria-hidden="true" className="h-4 w-4" />
                  ) : repository.indexingStatus === "READY" ? (
                    <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                  ) : (
                    <Rocket aria-hidden="true" className="h-4 w-4" />
                  )}
                </div>

                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-headline text-[16px] font-semibold leading-[24px] tracking-[-0.1px] text-[#14131f]">
                      {statusMeta.title}
                    </h2>
                    <span
                      className={`rounded-full border px-2 py-0.5 font-rt-mono text-[12px] font-medium ${statusMeta.badgeClass}`}
                    >
                      {statusMeta.pill}
                    </span>
                  </div>
                  <p className="text-[13px] leading-[18px] text-[#5d5c70]">
                    {statusMeta.desc}
                  </p>
                </div>
              </div>

              {canManage && isJobActive && activeJob ? (
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy || activeJob.cancelRequestedAt !== null}
                    onClick={() => void handleRepositoryAction("cancel")}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-[12px] font-medium text-[#14131f] transition-colors hover:border-[#ba1a1a] hover:text-[#ba1a1a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>
                      {action === "cancel" || activeJob.cancelRequestedAt !== null
                        ? "Cancelling…"
                        : "Cancel ingestion"}
                    </span>
                  </button>
                </div>
              ) : canManage && statusMeta.ctaLabel ? (
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleHeaderPrimaryClick}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#2a2fc9] px-4 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>
                      {action === "index"
                        ? "Queueing…"
                        : action === "sync"
                          ? "Syncing…"
                          : statusMeta.ctaLabel}
                    </span>
                  </button>
                </div>
              ) : null}
            </div>
          </section>

          {/* Editorial Repository Overview */}
          <section
            aria-label="Repository overview"
            className="overflow-hidden rounded-xl border border-[#e5e3ee] bg-white"
          >
            <div className="grid grid-cols-2 divide-y divide-[#e5e3ee] sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:grid-cols-5">
              <div className="flex flex-col gap-1 px-4 py-3">
                <span className="text-[12px] font-medium text-[#5d5c70]">
                  Connection
                </span>
                <span className="text-[14px] font-medium text-[#14131f]">
                  {repository.provider === "GITHUB"
                    ? "GitHub OAuth"
                    : repository.provider}
                </span>
              </div>
              <div className="flex flex-col gap-1 px-4 py-3">
                <span className="text-[12px] font-medium text-[#5d5c70]">
                  Current revision
                </span>
                <span className="font-rt-mono text-[12px] text-[#14131f] tabular-nums">
                  {repository.currentRevision
                    ? repository.currentRevision.commitSha.slice(0, 7)
                    : "Not indexed"}
                </span>
              </div>
              <div className="flex flex-col gap-1 px-4 py-3">
                <span className="text-[12px] font-medium text-[#5d5c70]">
                  Default branch
                </span>
                <span className="font-rt-mono text-[12px] text-[#14131f]">
                  {repository.defaultBranch}
                </span>
              </div>
              <div className="flex flex-col gap-1 px-4 py-3">
                <span className="text-[12px] font-medium text-[#5d5c70]">
                  Last synchronization
                </span>
                <span className="font-rt-mono text-[12px] text-[#14131f] tabular-nums">
                  {formatShortDate(repository.lastIndexedAt)}
                </span>
              </div>
              <div className="col-span-2 flex flex-col gap-1 px-4 py-3 sm:col-span-1">
                <span className="text-[12px] font-medium text-[#5d5c70]">
                  Ingestion status
                </span>
                <span className={`text-[14px] font-medium ${statusMeta.statusColor}`}>
                  {statusMeta.statusLabel}
                </span>
              </div>
            </div>
          </section>

          {/* Repository Intelligence */}
          <section
            aria-label="Repository intelligence"
            className="flex flex-col gap-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-headline text-[16px] font-semibold leading-[24px] tracking-[-0.1px] text-[#14131f]">
                Repository intelligence
              </h2>
              <span className="text-[13px] leading-[18px] text-[#5d5c70]">
                {statusMeta.intelHint}
              </span>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2">
              {intelligenceCards.map((card) => {
                const Icon = card.icon;
                return (
                  <article
                    key={card.id}
                    className={`flex h-full flex-col justify-between gap-4 rounded-xl border border-[#e5e3ee] p-4 transition-colors ${
                      isIndexed
                        ? "bg-white hover:border-[#c7cbf7] hover:bg-[#fcfcff]"
                        : "bg-[#fafafd]"
                    }`}
                  >
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#e5e3ee] bg-[#efecf9]">
                            <Icon
                              aria-hidden="true"
                              className={`h-4 w-4 ${
                                isIndexed ? "text-[#2a2fc9]" : "text-[#5d5c70]"
                              }`}
                            />
                          </span>
                          <h3 className="font-headline text-[16px] font-semibold text-[#14131f]">
                            {card.title}
                          </h3>
                        </div>
                        <span
                          className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 font-rt-mono text-[12px] font-medium ${
                            isIndexed
                              ? "border-[#a7f3d0] bg-[#ecfdf5] text-[#065f46]"
                              : "border-[#e5e3ee] bg-[#f0eff6] text-[#5d5c70]"
                          }`}
                        >
                          {statusMeta.intelBadge}
                        </span>
                      </div>
                      <p className="text-[13px] leading-[18px] text-[#5d5c70]">
                        {card.description}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-[#e5e3ee] pt-2">
                      <span className="font-rt-mono text-[12px] font-medium text-[#5d5c70]">
                        {card.meta}
                      </span>
                      {isIndexed ? (
                        <Link
                          href={card.href}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-[#2a2fc9] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
                        >
                          <span>Open</span>
                          <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                        </Link>
                      ) : (
                        <button
                          type="button"
                          disabled
                          className="inline-flex cursor-not-allowed items-center gap-1 text-[12px] font-medium text-[#5d5c70] opacity-50"
                        >
                          <span>Unavailable</span>
                          <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Repository Activity */}
          <section
            aria-label="Repository activity"
            className="flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-headline text-[16px] font-semibold leading-[24px] tracking-[-0.1px] text-[#14131f]">
                Repository activity
              </h2>
              <button
                type="button"
                onClick={() => {
                  const next = !showRevisions;
                  setShowRevisions(next);
                  if (next && !revisionPage && !isLoadingRevisions) {
                    void loadRevisions(1);
                  }
                }}
                className="text-[12px] font-medium text-[#5d5c70] transition-colors hover:text-[#14131f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2a2fc9]"
              >
                {showRevisions
                  ? "Hide revision history"
                  : `View revision history (${repository.revisionCount})`}
              </button>
            </div>

            <div className="divide-y divide-[#e5e3ee] rounded-xl border border-[#e5e3ee] bg-white">
              {activityEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="flex items-center justify-between gap-4 px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {ev.icon === "check" ? (
                      <CheckCircle2
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-[#065f46]"
                      />
                    ) : ev.icon === "error" ? (
                      <AlertCircle
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-[#ba1a1a]"
                      />
                    ) : ev.icon === "commit" ? (
                      <GitCommitHorizontal
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-[#2a2fc9]"
                      />
                    ) : (
                      <Link2
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-[#5d5c70]"
                      />
                    )}
                    <span className="truncate text-[12px] font-medium text-[#14131f]">
                      {ev.title}
                    </span>
                    <span className="truncate font-rt-mono text-[12px] text-[#5d5c70]">
                      {ev.detail}
                    </span>
                  </div>
                  <span className="shrink-0 font-rt-mono text-[12px] text-[#5d5c70] tabular-nums">
                    {ev.time}
                  </span>
                </div>
              ))}
            </div>

            {showRevisions ? (
              <div className="rounded-xl border border-[#e5e3ee] bg-white p-4">
                {revisionError ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-xs text-[#991b1b]"
                  >
                    {revisionError}
                  </div>
                ) : isLoadingRevisions ? (
                  <div
                    role="status"
                    className="flex items-center gap-2 text-xs text-[#5d5c70]"
                  >
                    <RefreshCw
                      aria-hidden="true"
                      className="h-3.5 w-3.5 animate-spin text-[#2a2fc9]"
                    />
                    <span>Loading revision history…</span>
                  </div>
                ) : revisionPage ? (
                  revisionPage.revisions.length === 0 ? (
                    <p className="text-center text-xs text-[#5d5c70]">
                      No revisions have been indexed yet.
                    </p>
                  ) : (
                    <>
                      <ul className="divide-y divide-[#e5e3ee]">
                        {revisionPage.revisions.map((revision) => (
                          <li key={revision.id} className="py-3 first:pt-0 last:pb-0">
                            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <code className="rounded bg-[#f0eff6] px-1.5 py-0.5 font-rt-mono text-[11px] text-[#2a2fc9]">
                                    {revision.commitSha.slice(0, 10)}
                                  </code>
                                  <span className="rounded-full border border-[#e5e3ee] px-2 py-0.5 text-[11px] text-[#5d5c70]">
                                    {revision.indexingStatus.toLowerCase()}
                                  </span>
                                  {revision.branch ? (
                                    <span className="font-rt-mono text-[11px] text-[#5d5c70]">
                                      {revision.branch}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-1 truncate text-xs font-medium text-[#14131f]">
                                  {revision.message || "No commit message"}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-1.5 font-rt-mono text-[11px] text-[#5d5c70]">
                                <span>+{revision.changeCounts.added}</span>
                                <span>~{revision.changeCounts.modified}</span>
                                <span>−{revision.changeCounts.deleted}</span>
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-3 flex items-center justify-between border-t border-[#e5e3ee] pt-3 text-xs text-[#5d5c70]">
                        <span>
                          Page {revisionPage.pagination.page} of{" "}
                          {revisionPage.pagination.totalPages}
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void loadRevisions(revisionPageNumber - 1)}
                            disabled={revisionPageNumber <= 1 || isLoadingRevisions}
                            className="rounded border border-[#e5e3ee] px-2.5 py-1 text-[#14131f] disabled:opacity-40"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            onClick={() => void loadRevisions(revisionPageNumber + 1)}
                            disabled={
                              !revisionPage.pagination.hasNextPage ||
                              isLoadingRevisions
                            }
                            className="rounded border border-[#e5e3ee] px-2.5 py-1 text-[#14131f] disabled:opacity-40"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    </>
                  )
                ) : null}
              </div>
            ) : null}
          </section>

          {/* Repository Settings / Removal Panel (opened via actions menu) */}
          {canManage && showManagePanel ? (
            <section
              aria-label="Repository settings and removal"
              className="rounded-xl border border-[#fecaca] bg-white p-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#fecaca] bg-[#fef2f2] text-[#ba1a1a]">
                    <Trash2 aria-hidden="true" className="h-4 w-4" />
                  </span>
                  <div>
                    <h2 className="font-headline text-[15px] font-semibold text-[#991b1b]">
                      Remove repository from workspace
                    </h2>
                    <p className="mt-1 text-[13px] leading-[18px] text-[#5d5c70]">
                      Removes this repository and its indexed graph, revisions, and investigations from {workspaceName}. Type{" "}
                      <code className="font-rt-mono text-[#14131f]">
                        {repository.fullName}
                      </code>{" "}
                      to confirm.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowManagePanel(false)}
                  className="text-xs font-medium text-[#5d5c70] hover:text-[#14131f]"
                >
                  Close
                </button>
              </div>

              <form
                onSubmit={handleDelete}
                className="mt-4 flex flex-col gap-2 sm:flex-row"
              >
                <input
                  type="text"
                  aria-label="Confirm repository full name"
                  value={deleteConfirmName}
                  onChange={(event) => setDeleteConfirmName(event.target.value)}
                  disabled={isDeleting}
                  placeholder={repository.fullName}
                  className="block w-full max-w-md rounded-md border border-[#e5e3ee] bg-white px-3 py-2 font-rt-mono text-sm text-[#14131f] placeholder:text-[#727183] focus:border-[#ba1a1a] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={
                    isDeleting ||
                    isBusy ||
                    deleteConfirmName !== repository.fullName
                  }
                  className="inline-flex items-center justify-center rounded-md bg-[#ba1a1a] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#991b1b] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isDeleting ? "Removing…" : "Remove repository"}
                </button>
              </form>
            </section>
          ) : null}
        </main>
      </div>

      <DashboardSearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onChoose={(selection) => {
          setSearchOpen(false);
          router.push(
            `/workspaces/${encodeURIComponent(repository.workspaceId)}/repositories/${encodeURIComponent(selection.repositoryId)}`,
          );
        }}
        repositoryResults={searchRepositories}
        investigationResults={[]}
        symbolResults={[]}
      />
    </div>
  );
}
