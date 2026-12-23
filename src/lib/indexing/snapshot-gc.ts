import "server-only";
import { prisma } from "@/lib/prisma";
import {
  createDefaultSnapshotStore,
  type SnapshotStore,
} from "@/lib/indexing/snapshot-store";

export const DEFAULT_SNAPSHOT_GC_GRACE_PERIOD_MS = 60 * 60 * 1000; // 1 hour
export const DEFAULT_FILE_INDEX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DB_LOOKUP_CHUNK_SIZE = 500;

export interface CollectOrphanedSnapshotsOptions {
  readonly db?: Pick<typeof prisma, "graphSnapshot">;
  readonly snapshotStore?: SnapshotStore;
  readonly gracePeriodMs?: number;
  readonly now?: Date;
}

export interface SnapshotGcResult {
  readonly scannedCount: number;
  readonly skippedRecentCount: number;
  readonly referencedCount: number;
  readonly deletedKeys: readonly string[];
  readonly errors: readonly string[];
}

/**
 * Safely removes unreferenced snapshot files older than `gracePeriodMs` (default 1 hour).
 * Aborts conservatively without deleting files if database verification fails.
 */
export async function collectOrphanedSnapshots(
  options: CollectOrphanedSnapshotsOptions = {},
): Promise<SnapshotGcResult> {
  const db = options.db ?? prisma;
  const snapshotStore = options.snapshotStore ?? createDefaultSnapshotStore();
  const gracePeriodMs = Math.max(
    60_000,
    options.gracePeriodMs ?? DEFAULT_SNAPSHOT_GC_GRACE_PERIOD_MS,
  );
  const nowMs = (options.now ?? new Date()).getTime();
  const cutoffMs = nowMs - gracePeriodMs;

  const entries = await snapshotStore.listSnapshots();
  const candidates: string[] = [];
  let skippedRecentCount = 0;

  for (const entry of entries) {
    if (entry.createdAt.getTime() > cutoffMs) {
      skippedRecentCount++;
      continue;
    }
    candidates.push(entry.storageKey);
  }

  if (candidates.length === 0) {
    return {
      scannedCount: entries.length,
      skippedRecentCount,
      referencedCount: 0,
      deletedKeys: [],
      errors: [],
    };
  }

  const referencedKeys = new Set<string>();
  const errors: string[] = [];

  try {
    for (let i = 0; i < candidates.length; i += DB_LOOKUP_CHUNK_SIZE) {
      const chunk = candidates.slice(i, i + DB_LOOKUP_CHUNK_SIZE);
      const rows = await db.graphSnapshot.findMany({
        where: {
          storageKey: { in: chunk },
        },
        select: {
          storageKey: true,
        },
      });
      for (const row of rows) {
        referencedKeys.add(row.storageKey);
      }
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Database verification failed during snapshot GC.";
    console.error("[snapshot-gc] Aborting cleanup due to DB error:", message);
    return {
      scannedCount: entries.length,
      skippedRecentCount,
      referencedCount: referencedKeys.size,
      deletedKeys: [],
      errors: [message],
    };
  }

  const deletedKeys: string[] = [];
  for (const key of candidates) {
    if (referencedKeys.has(key)) {
      continue;
    }
    try {
      await snapshotStore.deleteSnapshot(key);
      deletedKeys.push(key);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : `Failed to delete orphaned snapshot ${key}.`;
      console.error("[snapshot-gc] Delete error:", message);
      errors.push(message);
    }
  }

  return {
    scannedCount: entries.length,
    skippedRecentCount,
    referencedCount: referencedKeys.size,
    deletedKeys,
    errors,
  };
}

export interface CleanupStaleRepositoryFilesOptions {
  readonly db?: Pick<typeof prisma, "repositoryFile">;
  readonly retentionMs?: number;
  readonly now?: Date;
}

/**
 * Deletes indexed RepositoryFile rows older than `retentionMs` (default 7 days)
 * when their repository is no longer READY or its content index is stale.
 */
export async function cleanupStaleRepositoryFiles(
  options: CleanupStaleRepositoryFilesOptions = {},
): Promise<{ deletedCount: number }> {
  const db = options.db ?? prisma;
  const retentionMs = Math.max(
    60_000,
    options.retentionMs ?? DEFAULT_FILE_INDEX_RETENTION_MS,
  );
  const nowMs = (options.now ?? new Date()).getTime();
  const cutoff = new Date(nowMs - retentionMs);

  const result = await db.repositoryFile.deleteMany({
    where: {
      updatedAt: { lt: cutoff },
      OR: [
        { repository: { indexingStatus: { not: "READY" } } },
        { repository: { contentIndexedAt: { lt: cutoff } } },
      ],
    },
  });

  return { deletedCount: result.count };
}
