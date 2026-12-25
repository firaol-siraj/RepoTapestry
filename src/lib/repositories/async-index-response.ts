import type { IndexingStatus, RepositoryIndexJobKind, RepositoryIndexJobPhase, RepositoryIndexJobStatus } from "@/generated/prisma/enums";

export interface AsyncIndexJobPayload {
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

export interface SyncIndexResultPayload {
  readonly status: "INDEXED" | "UNCHANGED";
  readonly revision: {
    readonly id?: string;
    readonly commitSha: string;
    readonly branch: string | null;
    readonly indexingStatus: IndexingStatus;
    readonly indexedAt: string | null;
  };
  readonly diffSummary?: { readonly totalChanges: number };
  readonly snapshot: { readonly nodeCount: number; readonly edgeCount?: number } | null;
  readonly discoveredFileCount: number;
  readonly diagnosticCount?: number;
  readonly truncated?: boolean;
}

export type ParsedIndexEndpointResponse =
  | { readonly kind: "job"; readonly job: AsyncIndexJobPayload; readonly deduplicated: boolean }
  | { readonly kind: "indexing"; readonly indexing: SyncIndexResultPayload }
  | { readonly kind: "error"; readonly message: string };

export function extractIndexApiErrorMessage(payload: unknown, fallback: string): string {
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

export function parseIndexEndpointResponse(
  ok: boolean,
  payload: unknown,
  fallbackError = "Unable to queue repository ingestion.",
): ParsedIndexEndpointResponse {
  if (!ok || !payload || typeof payload !== "object") {
    return {
      kind: "error",
      message: extractIndexApiErrorMessage(payload, fallbackError),
    };
  }

  const record = payload as {
    job?: AsyncIndexJobPayload;
    deduplicated?: boolean;
    indexing?: SyncIndexResultPayload;
  };

  if (record.job && typeof record.job === "object" && typeof record.job.id === "string") {
    return {
      kind: "job",
      job: record.job,
      deduplicated: Boolean(record.deduplicated),
    };
  }

  if (record.indexing && typeof record.indexing === "object") {
    return {
      kind: "indexing",
      indexing: record.indexing,
    };
  }

  return {
    kind: "error",
    message: extractIndexApiErrorMessage(payload, fallbackError),
  };
}

export function formatTruncationNotice(
  truncated: boolean,
  reason?: "max_files_reached" | "max_total_bytes_reached" | null,
): string | null {
  if (!truncated) return null;
  if (reason === "max_total_bytes_reached") {
    return "Repository size limit reached (50 MiB). Indexing stopped after reaching the total source budget.";
  }
  if (reason === "max_files_reached") {
    return "Maximum file count reached. Indexing stopped after reaching the configured file limit.";
  }
  return "Repository index was truncated due to configured ingestion limits.";
}
