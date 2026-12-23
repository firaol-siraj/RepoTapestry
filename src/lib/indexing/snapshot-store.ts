import "server-only";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getSnapshotStorageEnv } from "@/lib/env";
import type {
  ParsedGraphEdge,
  ParsedGraphNode,
} from "@/lib/parsing/graph-types";
import { ServiceError } from "@/lib/services/errors";

const SAFE_STORAGE_KEY_REGEX = /^snap_[a-f0-9-]+\.json$/i;

export interface RepositoryGraphSnapshotPayload {
  readonly schemaVersion: 1;
  readonly repositoryId: string;
  readonly commitSha: string;
  readonly branch: string | null;
  readonly generatedAt: string;
  readonly nodes: readonly ParsedGraphNode[];
  readonly edges: readonly ParsedGraphEdge[];
}

export interface StoredSnapshotMetadata {
  readonly storageKey: string;
  readonly format: "json";
  readonly checksum: string;
  readonly byteSize: number;
}

export interface StoredSnapshotEntry {
  readonly storageKey: string;
  readonly createdAt: Date;
  readonly byteSize: number;
}

export interface SnapshotStore {
  writeSnapshot(
    payload: RepositoryGraphSnapshotPayload,
  ): Promise<StoredSnapshotMetadata>;
  readSnapshot(storageKey: string): Promise<RepositoryGraphSnapshotPayload>;
  deleteSnapshot(storageKey: string): Promise<void>;
  listSnapshots(): Promise<readonly StoredSnapshotEntry[]>;
}

function assertValidStorageKey(storageKey: string): string {
  if (
    !SAFE_STORAGE_KEY_REGEX.test(storageKey) ||
    storageKey.includes("..") ||
    storageKey.includes("/") ||
    storageKey.includes("\\")
  ) {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "Invalid snapshot storage key.",
    );
  }
  return storageKey;
}

function isValidSnapshotPayload(
  value: unknown,
): value is RepositoryGraphSnapshotPayload {
  if (!value || typeof value !== "object") {
    return false;
  }

  const record = value as Partial<RepositoryGraphSnapshotPayload>;
  return (
    record.schemaVersion === 1 &&
    typeof record.repositoryId === "string" &&
    typeof record.commitSha === "string" &&
    typeof record.generatedAt === "string" &&
    Array.isArray(record.nodes) &&
    Array.isArray(record.edges)
  );
}

/**
 * Local filesystem implementation of `SnapshotStore` using unpredictable storage keys,
 * path-traversal validation, and atomic temp-file + rename writes.
 */
export class LocalFilesystemSnapshotStore implements SnapshotStore {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(
      baseDir ?? getSnapshotStorageEnv().snapshotStorageDir,
    );
  }

  private async ensureBaseDir(): Promise<string> {
    await fs.mkdir(this.baseDir, { recursive: true });
    return fs.realpath(this.baseDir);
  }

  private async resolveSafePath(storageKey: string): Promise<string> {
    const safeKey = assertValidStorageKey(storageKey);
    const rootReal = await this.ensureBaseDir();
    const candidate = path.resolve(rootReal, safeKey);
    const rel = path.relative(rootReal, candidate);

    if (rel.startsWith("..") || path.isAbsolute(rel) || rel !== safeKey) {
      throw new ServiceError(
        "BAD_REQUEST",
        400,
        "Snapshot path escapes configured storage directory.",
      );
    }

    return candidate;
  }

  async writeSnapshot(
    payload: RepositoryGraphSnapshotPayload,
  ): Promise<StoredSnapshotMetadata> {
    const storageKey = `snap_${randomUUID()}.json`;
    const targetPath = await this.resolveSafePath(storageKey);
    const rootReal = path.dirname(targetPath);
    const tempPath = path.join(rootReal, `.tmp-${storageKey}-${randomUUID()}`);

    const serialized = JSON.stringify(payload);
    const buffer = Buffer.from(serialized, "utf8");
    const checksum = createHash("sha256").update(buffer).digest("hex");

    try {
      await fs.writeFile(tempPath, buffer, { mode: 0o600 });
      await fs.rename(tempPath, targetPath);
    } catch {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        "Failed to write graph snapshot to storage.",
      );
    }

    return {
      storageKey,
      format: "json",
      checksum,
      byteSize: buffer.byteLength,
    };
  }

  async readSnapshot(
    storageKey: string,
  ): Promise<RepositoryGraphSnapshotPayload> {
    const targetPath = await this.resolveSafePath(storageKey);

    let raw: string;
    try {
      raw = await fs.readFile(targetPath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new ServiceError(
          "NOT_FOUND",
          404,
          "Graph snapshot was not found in storage.",
        );
      }
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        "Failed to read graph snapshot from storage.",
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        "Stored graph snapshot is corrupted.",
      );
    }

    if (!isValidSnapshotPayload(parsed)) {
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        "Stored graph snapshot failed structural validation.",
      );
    }

    return parsed;
  }

  async deleteSnapshot(storageKey: string): Promise<void> {
    const targetPath = await this.resolveSafePath(storageKey);
    await fs.rm(targetPath, { force: true });
  }

  async listSnapshots(): Promise<readonly StoredSnapshotEntry[]> {
    const rootReal = await this.ensureBaseDir();
    let entries;
    try {
      entries = await fs.readdir(rootReal, { withFileTypes: true });
    } catch {
      return [];
    }

    const result: StoredSnapshotEntry[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) {
        continue;
      }
      if (!SAFE_STORAGE_KEY_REGEX.test(entry.name)) {
        continue;
      }

      const fullPath = path.join(rootReal, entry.name);
      try {
        const stats = await fs.lstat(fullPath);
        if (stats.isSymbolicLink() || !stats.isFile()) {
          continue;
        }
        result.push({
          storageKey: entry.name,
          createdAt: stats.mtime,
          byteSize: stats.size,
        });
      } catch {
        // Skip entries that disappear or become unreadable during listing.
      }
    }

    return result;
  }
}

export function createDefaultSnapshotStore(): SnapshotStore {
  return new LocalFilesystemSnapshotStore();
}
