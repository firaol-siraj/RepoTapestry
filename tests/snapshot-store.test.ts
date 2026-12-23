import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EnvConfigurationError, validateSnapshotStorageDir } from "../src/lib/env";
import { collectOrphanedSnapshots } from "../src/lib/indexing/snapshot-gc";
import {
  LocalFilesystemSnapshotStore,
  type RepositoryGraphSnapshotPayload,
} from "../src/lib/indexing/snapshot-store";
import { ServiceError } from "../src/lib/services/errors";

describe("snapshot-store", () => {
  it("writes, reads, and deletes snapshots atomically with checksum validation", async () => {
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-snap-"),
    );

    try {
      const store = new LocalFilesystemSnapshotStore(tempDir);
      const payload: RepositoryGraphSnapshotPayload = {
        schemaVersion: 1,
        repositoryId: "repo_1",
        commitSha: "abc1234",
        branch: "main",
        generatedAt: "2026-12-11T10:00:00.000Z",
        nodes: [],
        edges: [],
      };

      const meta = await store.writeSnapshot(payload);
      assert.match(meta.storageKey, /^snap_[a-f0-9-]+\.json$/i);
      assert.equal(meta.format, "json");
      assert.equal(meta.checksum.length, 64);
      assert.ok(meta.byteSize > 0);

      const loaded = await store.readSnapshot(meta.storageKey);
      assert.deepEqual(loaded, payload);

      await store.deleteSnapshot(meta.storageKey);
      await assert.rejects(
        () => store.readSnapshot(meta.storageKey),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "NOT_FOUND" &&
          err.statusCode === 404,
      );
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects path traversal and handles corrupted snapshot payloads safely", async () => {
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-snap-corrupt-"),
    );

    try {
      const store = new LocalFilesystemSnapshotStore(tempDir);

      await assert.rejects(
        () => store.readSnapshot("../escape.json"),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "BAD_REQUEST" &&
          err.statusCode === 400,
      );

      // Write corrupted JSON using a valid key format
      const corruptKey = "snap_00000000-0000-0000-0000-000000000001.json";
      await fs.writeFile(path.join(tempDir, corruptKey), "{not-valid-json");

      await assert.rejects(
        () => store.readSnapshot(corruptKey),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "BAD_GATEWAY" &&
          err.statusCode === 502,
      );

      // Write structurally invalid JSON
      const invalidStructKey =
        "snap_00000000-0000-0000-0000-000000000002.json";
      await fs.writeFile(
        path.join(tempDir, invalidStructKey),
        JSON.stringify({ wrong: true }),
      );

      await assert.rejects(
        () => store.readSnapshot(invalidStructKey),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "BAD_GATEWAY" &&
          err.statusCode === 502,
      );
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("validates SNAPSHOT_STORAGE_DIR", () => {
    const defaultDir = validateSnapshotStorageDir(undefined);
    assert.ok(defaultDir.endsWith(path.join(".data", "snapshots")));

    assert.throws(
      () => validateSnapshotStorageDir("/tmp/bad\0path"),
      EnvConfigurationError,
    );
  });

  it("collects only old unreferenced snapshots and aborts safely on DB error", async () => {
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-snap-gc-"),
    );

    try {
      const store = new LocalFilesystemSnapshotStore(tempDir);
      const basePayload: RepositoryGraphSnapshotPayload = {
        schemaVersion: 1,
        repositoryId: "repo_1",
        commitSha: "abc1234",
        branch: "main",
        generatedAt: "2026-12-11T10:00:00.000Z",
        nodes: [],
        edges: [],
      };

      const referencedMeta = await store.writeSnapshot(basePayload);
      const orphanMeta = await store.writeSnapshot(basePayload);
      const recentMeta = await store.writeSnapshot(basePayload);
      await fs.writeFile(path.join(tempDir, "README.txt"), "keep-me");

      // Backdate referencedMeta and orphanMeta by 2 hours
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await fs.utimes(
        path.join(tempDir, referencedMeta.storageKey),
        twoHoursAgo,
        twoHoursAgo,
      );
      await fs.utimes(
        path.join(tempDir, orphanMeta.storageKey),
        twoHoursAgo,
        twoHoursAgo,
      );

      // DB error aborts without deleting anything
      const dbErrorResult = await collectOrphanedSnapshots({
        snapshotStore: store,
        db: {
          graphSnapshot: {
            findMany: async () => {
              throw new Error("DB unavailable");
            },
          },
        } as never,
      });
      assert.equal(dbErrorResult.deletedKeys.length, 0);
      assert.equal(dbErrorResult.errors.length, 1);

      // Normal GC deletes only orphanMeta
      const gcResult = await collectOrphanedSnapshots({
        snapshotStore: store,
        db: {
          graphSnapshot: {
            findMany: async () => [{ storageKey: referencedMeta.storageKey }],
          },
        } as never,
      });

      assert.equal(gcResult.scannedCount, 3);
      assert.equal(gcResult.skippedRecentCount, 1);
      assert.equal(gcResult.referencedCount, 1);
      assert.deepEqual(gcResult.deletedKeys, [orphanMeta.storageKey]);
      assert.equal(gcResult.errors.length, 0);

      // Referenced, recent, and non-snapshot files still exist
      await store.readSnapshot(referencedMeta.storageKey);
      await store.readSnapshot(recentMeta.storageKey);
      const readme = await fs.readFile(path.join(tempDir, "README.txt"), "utf8");
      assert.equal(readme, "keep-me");

      // Second run is idempotent
      const secondRun = await collectOrphanedSnapshots({
        snapshotStore: store,
        db: {
          graphSnapshot: {
            findMany: async () => [{ storageKey: referencedMeta.storageKey }],
          },
        } as never,
      });
      assert.equal(secondRun.deletedKeys.length, 0);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
