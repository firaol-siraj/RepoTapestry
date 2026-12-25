import "server-only";
import type {
  RepositoryIndexJob,
  RepositoryIndexJobKind,
  RepositoryIndexJobPhase,
  RepositoryIndexJobStatus,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import {
  canUserReadRepository,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import {
  isUniqueConstraintError,
  lockWorkspaceForMutation,
  requireWorkspaceMembership,
  type PrismaExecutor,
} from "@/lib/services/workspace-service";
import { indexRepositorySchema } from "@/lib/validation/indexing";

export interface SerializedRepositoryIndexJob {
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

export interface EnqueueManualIndexJobResult {
  readonly job: SerializedRepositoryIndexJob;
  readonly deduplicated: boolean;
}

export function serializeRepositoryIndexJob(
  job: Pick<
    RepositoryIndexJob,
    | "id"
    | "workspaceId"
    | "repositoryId"
    | "kind"
    | "status"
    | "phase"
    | "requestedRef"
    | "totalFiles"
    | "processedFiles"
    | "skippedFilesCount"
    | "truncated"
    | "commitSha"
    | "attemptCount"
    | "lastError"
    | "cancelRequestedAt"
    | "startedAt"
    | "completedAt"
    | "createdAt"
    | "updatedAt"
  >,
): SerializedRepositoryIndexJob {
  return {
    id: job.id,
    workspaceId: job.workspaceId,
    repositoryId: job.repositoryId,
    kind: job.kind,
    status: job.status,
    phase: job.phase,
    requestedRef: job.requestedRef,
    totalFiles: job.totalFiles,
    processedFiles: job.processedFiles,
    skippedFilesCount: job.skippedFilesCount,
    truncated: job.truncated,
    commitSha: job.commitSha,
    attemptCount: job.attemptCount,
    lastError: job.lastError,
    cancelRequestedAt: job.cancelRequestedAt?.toISOString() ?? null,
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

export async function enqueueManualIndexJobInTx(
  tx: PrismaExecutor,
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  input: { readonly ref?: string } = {},
): Promise<EnqueueManualIndexJobResult> {
  await lockWorkspaceForMutation(tx, workspaceId);
  await requireWorkspaceMembership(
    tx,
    actorUserId,
    workspaceId,
    "INDEX_REPOSITORIES",
  );

  const repository = await tx.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
    select: {
      id: true,
      visibility: true,
      indexingStatus: true,
      syncUserId: true,
    },
  });

  if (!repository) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  if (repository.visibility === "INTERNAL") {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "Internal GitHub repositories cannot be indexed.",
    );
  }
  if (repository.visibility === "PRIVATE" && !repository.syncUserId) {
    throw new ServiceError(
      "FORBIDDEN",
      403,
      "A connected GitHub account is required to index a private repository.",
    );
  }

  const existingActive = await tx.repositoryIndexJob.findFirst({
    where: {
      workspaceId,
      repositoryId,
      status: { in: ["PENDING", "PROCESSING"] },
    },
    orderBy: { createdAt: "desc" },
  });

  if (existingActive) {
    return {
      job: serializeRepositoryIndexJob(existingActive),
      deduplicated: true,
    };
  }

  if (repository.indexingStatus === "INDEXING") {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Repository indexing is already in progress.",
    );
  }

  const created = await tx.repositoryIndexJob.create({
    data: {
      workspaceId,
      repositoryId,
      requestedByUserId: actorUserId,
      kind: "MANUAL",
      status: "PENDING",
      phase: "QUEUED",
      requestedRef: input.ref ?? null,
    },
  });

  return {
    job: serializeRepositoryIndexJob(created),
    deduplicated: false,
  };
}

export async function enqueueManualIndexJob(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  rawInput: unknown = {},
  db: PrismaExecutor = prisma,
): Promise<EnqueueManualIndexJobResult> {
  const input = indexRepositorySchema.parse(rawInput ?? {});

  try {
    return await db.$transaction((tx) =>
      enqueueManualIndexJobInTx(tx, actorUserId, workspaceId, repositoryId, input),
    );
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const existingActive = await db.repositoryIndexJob.findFirst({
        where: {
          workspaceId,
          repositoryId,
          status: { in: ["PENDING", "PROCESSING"] },
        },
        orderBy: { createdAt: "desc" },
      });
      if (existingActive) {
        return {
          job: serializeRepositoryIndexJob(existingActive),
          deduplicated: true,
        };
      }
      throw new ServiceError(
        "CONFLICT",
        409,
        "An active indexing job already exists for this repository.",
      );
    }
    throw error;
  }
}

export async function getRepositoryIndexJob(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  jobId: string,
  db: PrismaExecutor = prisma,
  accessDeps: RepositoryAccessDeps = {},
): Promise<SerializedRepositoryIndexJob> {
  await requireWorkspaceMembership(db, actorUserId, workspaceId);

  const repository = await db.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
    select: {
      id: true,
      owner: true,
      name: true,
      fullName: true,
      externalId: true,
      visibility: true,
    },
  });

  if (!repository) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const access = await canUserReadRepository(
    actorUserId,
    repository,
    accessDeps,
  );
  if (!access.allowed) {
    if (access.unavailable) {
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        "GitHub is unavailable. Please try again later.",
      );
    }
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const job = await db.repositoryIndexJob.findFirst({
    where: {
      id: jobId,
      workspaceId,
      repositoryId,
    },
  });

  if (!job) {
    throw new ServiceError("NOT_FOUND", 404, "Indexing job not found.");
  }

  return serializeRepositoryIndexJob(job);
}

export async function getLatestRepositoryIndexJob(
  workspaceId: string,
  repositoryId: string,
  db: PrismaExecutor = prisma,
): Promise<SerializedRepositoryIndexJob | null> {
  const job = await db.repositoryIndexJob.findFirst({
    where: {
      workspaceId,
      repositoryId,
    },
    orderBy: [{ createdAt: "desc" }],
  });

  return job ? serializeRepositoryIndexJob(job) : null;
}

export async function cancelRepositoryIndexJob(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  jobId: string,
  db: PrismaExecutor = prisma,
): Promise<SerializedRepositoryIndexJob> {
  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireWorkspaceMembership(
      tx,
      actorUserId,
      workspaceId,
      "INDEX_REPOSITORIES",
    );

    const job = await tx.repositoryIndexJob.findFirst({
      where: {
        id: jobId,
        workspaceId,
        repositoryId,
      },
    });

    if (!job) {
      throw new ServiceError("NOT_FOUND", 404, "Indexing job not found.");
    }

    if (
      job.status === "COMPLETED" ||
      job.status === "FAILED" ||
      job.status === "CANCELLED"
    ) {
      throw new ServiceError(
        "CONFLICT",
        409,
        "This indexing job has already finished.",
      );
    }

    const now = new Date();
    if (job.status === "PENDING") {
      const updated = await tx.repositoryIndexJob.update({
        where: { id: job.id },
        data: {
          status: "CANCELLED",
          phase: "CANCELLED",
          cancelRequestedAt: now,
          completedAt: now,
          lastError: null,
        },
      });
      return serializeRepositoryIndexJob(updated);
    }

    const updated = await tx.repositoryIndexJob.update({
      where: { id: job.id },
      data: {
        cancelRequestedAt: job.cancelRequestedAt ?? now,
      },
    });
    return serializeRepositoryIndexJob(updated);
  });
}
