import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import "dotenv/config";
import { prisma } from "../../src/lib/prisma";
import { LocalFilesystemSnapshotStore } from "../../src/lib/indexing/snapshot-store";
import type {
  ParsedGraphEdge,
  ParsedGraphNode,
  ParsedRepositorySnapshot,
} from "../../src/lib/parsing/graph-types";
import { ServiceError } from "../../src/lib/services/errors";
import {
  indexWorkspaceRepository,
  recoverStuckIndexingLock,
} from "../../src/lib/services/indexing-service";
import { processQueuedIndexJobs, recoverStaleIndexJobs } from "../../src/lib/services/indexing-maintenance-service";
import { deleteRepositoriesWithDependencies, deleteWorkspace } from "../../src/lib/services/workspace-service";

function buildSyntheticSnapshot(
  commitSha: string,
  nodeCount: number,
  edgeCount: number,
): ParsedRepositorySnapshot {
  const nodes: ParsedGraphNode[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const filePath = `src/mod_${Math.floor(i / 20)}.ts`;
    const isFile = i % 20 === 0;
    nodes.push({
      externalKey: isFile ? `${filePath}#${i}` : `${filePath}::fn_${i}`,
      kind: isFile ? "FILE" : "FUNCTION",
      name: isFile ? `mod_${i}.ts` : `fn_${i}`,
      qualifiedName: isFile ? filePath : `fn_${i}`,
      filePath,
      language: "typescript",
      startLine: 1,
      endLine: 5,
      startColumn: 1,
      endColumn: 2,
      signature: isFile ? null : `function fn_${i}()`,
      contentHash: `hash_${commitSha}_${i}`,
      metadata: { index: i },
    });
  }

  const edgeTypes = ["CALLS", "REFERENCES"] as const;
  const edges: ParsedGraphEdge[] = [];
  const seenEdgeKeys = new Set<string>();

  for (let i = 0; i < edgeCount; i++) {
    const srcIndex = i % nodeCount;
    const round = Math.floor(i / nodeCount);
    const offset =
      nodeCount > 1 ? (Math.floor(round / edgeTypes.length) % (nodeCount - 1)) + 1 : 0;
    const tgtIndex = (srcIndex + offset) % nodeCount;
    const type = edgeTypes[round % edgeTypes.length];

    const src = nodes[srcIndex];
    const tgt = nodes[tgtIndex];
    const uniqueKey = `${src.externalKey}\0${tgt.externalKey}\0${type}`;

    assert.equal(
      seenEdgeKeys.has(uniqueKey),
      false,
      `Duplicate synthetic edge generated: ${uniqueKey}`,
    );
    seenEdgeKeys.add(uniqueKey);

    edges.push({
      sourceExternalKey: src.externalKey,
      targetExternalKey: tgt.externalKey,
      type,
      metadata: null,
    });
  }

  assert.equal(edges.length, edgeCount);
  assert.equal(seenEdgeKeys.size, edgeCount);

  return {
    metadata: {
      commitSha,
      branch: "main",
      requestedRef: "main",
      isDetachedHead: false,
      message: `Synthetic ${commitSha}`,
      authorName: "PG Integration",
      authorEmail: "pg@repotapestry.local",
      committedAt: new Date("2026-12-11T12:00:00.000Z"),
      rootDir: "/tmp/synthetic",
    },
    discoveredFileCount: Math.ceil(nodeCount / 20),
    skippedFiles: [],
    truncated: false,
    diagnostics: [],
    graph: {
      nodes,
      edges,
      stats: {
        nodeCount: nodes.length,
        edgeCount: edges.length,
        deduplicatedNodeCount: 0,
        deduplicatedEdgeCount: 0,
        droppedDanglingEdgeCount: 0,
      },
    },
  };
}

describe("PostgreSQL 18 indexing integration", () => {
  const suffix = randomUUID().slice(0, 8);
  const ownerId = `pg_owner_${suffix}`;
  const adminId = `pg_admin_${suffix}`;
  const memberId = `pg_member_${suffix}`;
  const workspaceId = `pg_ws_${suffix}`;
  const createdRepoIds: string[] = [];
  let snapDir = "";

  before(async () => {
    await prisma.$queryRaw`SELECT 1`;
    snapDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-pg-snap-"),
    );

    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `${ownerId}@test.local`, name: "PG Owner" },
        { id: adminId, email: `${adminId}@test.local`, name: "PG Admin" },
        { id: memberId, email: `${memberId}@test.local`, name: "PG Member" },
      ],
    });

    await prisma.workspace.create({
      data: {
        id: workspaceId,
        name: `PG Test ${suffix}`,
        slug: `pg-test-${suffix}`,
        members: {
          create: [
            { userId: ownerId, role: "OWNER" },
            { userId: adminId, role: "ADMIN" },
            { userId: memberId, role: "MEMBER" },
          ],
        },
      },
    });
  });

  after(async () => {
    try {
      if (createdRepoIds.length > 0) {
        await prisma.$transaction(async (tx) => {
          await deleteRepositoriesWithDependencies(tx, createdRepoIds);
        });
      }
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, adminId, memberId] } },
      });
    } finally {
      if (snapDir) {
        await fs.rm(snapDir, { recursive: true, force: true });
      }
      await prisma.$disconnect();
    }
  });

  async function createTestRepo(name: string) {
    const repo = await prisma.repository.create({
      data: {
        workspaceId,
        provider: "GITHUB",
        owner: "pg-test",
        name,
        fullName: `pg-test/${name}`,
        defaultBranch: "main",
        visibility: "PRIVATE",
      },
    });
    createdRepoIds.push(repo.id);
    return repo;
  }

  it("1. enforces atomic concurrent lock acquisition (one succeeds, one receives 409)", async () => {
    const repo = await createTestRepo(`concurrent-${suffix}`);
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);

    const slowCheckout = async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return buildSyntheticSnapshot(`conc_${suffix}`, 4, 2);
    };

    const results = await Promise.allSettled([
      indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutAndParse: slowCheckout,
      }),
      indexWorkspaceRepository(adminId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutAndParse: slowCheckout,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    const reason = (rejected[0] as PromiseRejectedResult).reason;
    assert.ok(reason instanceof ServiceError);
    assert.equal(reason.code, "CONFLICT");
    assert.equal(reason.statusCode, 409);
  });

  it("2. persists large graphs (>1,500 nodes and >2,500 edges) and BigInt byteSize cleanly", async () => {
    const repo = await createTestRepo(`large-${suffix}`);
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);

    const result = await indexWorkspaceRepository(
      ownerId,
      workspaceId,
      repo.id,
      {},
      {
        snapshotStore,
        checkoutAndParse: async () =>
          buildSyntheticSnapshot(`large_${suffix}`, 1600, 2600),
      },
    );

    assert.equal(result.status, "INDEXED");
    assert.equal(result.diffSummary.addedNodes, 1600);
    assert.equal(result.diffSummary.addedEdges, 2600);

    const [nodeCount, edgeCount, snap] = await Promise.all([
      prisma.graphNode.count({ where: { repositoryId: repo.id } }),
      prisma.graphEdge.count({ where: { repositoryId: repo.id } }),
      prisma.graphSnapshot.findUnique({
        where: { revisionId: result.revision.id },
      }),
    ]);

    assert.equal(nodeCount, 1600);
    assert.equal(edgeCount, 2600);
    assert.ok(snap);
    assert.equal(typeof snap.byteSize, "bigint");
    assert.ok((snap.byteSize ?? BigInt(0)) > BigInt(0));
  });

  it("3. enforces composite foreign keys across repositories", async () => {
    const repoA = await createTestRepo(`fk-a-${suffix}`);
    const repoB = await createTestRepo(`fk-b-${suffix}`);

    const nodeA = await prisma.graphNode.create({
      data: {
        repositoryId: repoA.id,
        externalKey: "a.ts",
        kind: "FILE",
        name: "a.ts",
        qualifiedName: "a.ts",
        filePath: "a.ts",
        language: "typescript",
      },
    });
    const nodeB = await prisma.graphNode.create({
      data: {
        repositoryId: repoB.id,
        externalKey: "b.ts",
        kind: "FILE",
        name: "b.ts",
        qualifiedName: "b.ts",
        filePath: "b.ts",
        language: "typescript",
      },
    });

    await assert.rejects(() =>
      prisma.graphEdge.create({
        data: {
          repositoryId: repoA.id,
          sourceNodeId: nodeA.id,
          targetNodeId: nodeB.id,
          type: "IMPORTS",
        },
      }),
    );
  });

  it("4. preserves committed snapshot when post-commit acknowledgment fails", async () => {
    const repo = await createTestRepo(`postcommit-${suffix}`);
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
    let failureInjected = false;

    const wrappedPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === "$transaction") {
          return async (...args: Parameters<typeof prisma.$transaction>) => {
            const result = await target.$transaction(...args);
            if (!failureInjected && await target.graphSnapshot.findFirst({ where: { repositoryId: repo.id }, select: { id: true } })) {
              failureInjected = true;
              throw new Error("Simulated post-commit network drop");
            }
            return result;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    await assert.rejects(() =>
      indexWorkspaceRepository(
        ownerId,
        workspaceId,
        repo.id,
        {},
        {
          db: wrappedPrisma,
          snapshotStore,
          checkoutAndParse: async () =>
            buildSyntheticSnapshot(`post_${suffix}`, 2, 1),
        },
      ),
      (error: unknown) => error instanceof Error,
    );

    const snap = await prisma.graphSnapshot.findFirst({
      where: { repositoryId: repo.id },
    });
    assert.ok(snap);
    const loaded = await snapshotStore.readSnapshot(snap.storageKey);
    assert.equal(loaded.commitSha, `post_${suffix}`);
  });

  it("5. protects historical READY revisions (A -> B -> A returns 409) and enforces recovery RBAC", async () => {
    const repo = await createTestRepo(`hist-${suffix}`);
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);

    await indexWorkspaceRepository(
      ownerId,
      workspaceId,
      repo.id,
      {},
      {
        snapshotStore,
        checkoutAndParse: async () =>
          buildSyntheticSnapshot(`sha_a_${suffix}`, 2, 1),
      },
    );

    const revB = await indexWorkspaceRepository(
      ownerId,
      workspaceId,
      repo.id,
      {},
      {
        snapshotStore,
        checkoutAndParse: async () =>
          buildSyntheticSnapshot(`sha_b_${suffix}`, 3, 2),
      },
    );

    await assert.rejects(
      () =>
        indexWorkspaceRepository(
          ownerId,
          workspaceId,
          repo.id,
          {},
          {
            snapshotStore,
            checkoutAndParse: async () =>
              buildSyntheticSnapshot(`sha_a_${suffix}`, 2, 1),
          },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CONFLICT" &&
        err.statusCode === 409,
    );

    const current = await prisma.repository.findUniqueOrThrow({
      where: { id: repo.id },
    });
    assert.equal(current.currentRevisionId, revB.revision.id);
    assert.equal(current.indexingStatus, "READY");

    // Stale lock recovery RBAC
    await prisma.repository.update({
      where: { id: repo.id },
      data: {
        indexingStatus: "INDEXING",
        indexingHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    });

    await assert.rejects(
      () => recoverStuckIndexingLock(memberId, workspaceId, repo.id),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "FORBIDDEN" &&
        err.statusCode === 403,
    );

    const recovered = await recoverStuckIndexingLock(
      adminId,
      workspaceId,
      repo.id,
    );
    assert.equal(recovered.indexingStatus, "FAILED");
  });

  it("6. prevents duplicate active index jobs for one repository", async () => {
    const repo = await createTestRepo(`jobs-${suffix}`);
    const first = await prisma.repositoryIndexJob.createMany({
      data: [{ workspaceId, repositoryId: repo.id, requestedByUserId: ownerId, batchId: `batch-a-${suffix}`, kind: "WORKSPACE_REINDEX" }],
      skipDuplicates: true,
    });
    const duplicate = await prisma.repositoryIndexJob.createMany({
      data: [{ workspaceId, repositoryId: repo.id, requestedByUserId: ownerId, batchId: `batch-b-${suffix}`, kind: "AUTO_UPDATE" }],
      skipDuplicates: true,
    });
    assert.equal(first.count, 1);
    assert.equal(duplicate.count, 0);
    assert.equal(await prisma.repositoryIndexJob.count({ where: { repositoryId: repo.id, status: { in: ["PENDING", "PROCESSING"] } } }), 1);

    await prisma.repositoryIndexJob.updateMany({ where: { repositoryId: repo.id, status: "PENDING" }, data: { status: "COMPLETED", completedAt: new Date() } });
    const afterCompletion = await prisma.repositoryIndexJob.createMany({
      data: [{ workspaceId, repositoryId: repo.id, requestedByUserId: ownerId, batchId: `batch-c-${suffix}`, kind: "WORKSPACE_REINDEX" }],
      skipDuplicates: true,
    });
    assert.equal(afterCompletion.count, 1);
  });

  it("7. force reindex refreshes indexed files at the same HEAD", async () => {
    const repo = await createTestRepo(`force-reindex-${suffix}`);
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
    const commitSha = `force_${suffix}`;
    const file = (filePath: string, content: string) => ({
      filePath,
      language: "typescript",
      lineCount: 1,
      byteSize: content.length,
      contentHash: `hash-${content}`,
      content,
    });

    const firstResult = await indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
      snapshotStore,
      checkoutAndParse: async () => ({
        ...buildSyntheticSnapshot(commitSha, 2, 1),
        searchFiles: [file("src/keep.ts", "export const kept = true;"), file("secrets/token.ts", "secret")],
      }),
    });
    const indexedRepo = await prisma.repository.findUniqueOrThrow({ where: { id: repo.id } });
    assert.equal(indexedRepo.currentRevisionId, firstResult.revision.id);
    assert.equal(await prisma.repositoryFile.count({ where: { repositoryId: repo.id } }), 2);

    const result = await indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
      snapshotStore,
      forceReindex: true,
      indexingSettings: { skipBuiltIns: true, exclusionPatterns: "secrets/**" },
      checkoutAndParse: async () => ({
        ...buildSyntheticSnapshot(commitSha, 2, 1),
        searchFiles: [file("src/keep.ts", "export const kept = true;")],
      }),
    });

    assert.equal(result.status, "INDEXED");
    assert.deepEqual(
      (await prisma.repositoryFile.findMany({ where: { repositoryId: repo.id }, select: { filePath: true } }))
        .map(({ filePath }) => filePath),
      ["src/keep.ts"],
    );
  });

  it("8. fails queued jobs when their requester or sync account leaves, and cascades deleted-workspace jobs", async () => {
    let runIndexCalls = 0;
    const runIndex = async () => {
      runIndexCalls += 1;
      return { status: "INDEXED" } as never;
    };

    const requesterRepo = await createTestRepo(`requester-removed-${suffix}`);
    await prisma.repository.update({ where: { id: requesterRepo.id }, data: { syncUserId: ownerId } });
    const requesterJob = await prisma.repositoryIndexJob.create({
      data: { workspaceId, repositoryId: requesterRepo.id, requestedByUserId: adminId, kind: "WORKSPACE_REINDEX", createdAt: new Date("2000-01-01T00:00:00.000Z") },
    });
    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId: adminId } } });
    const requesterResult = await processQueuedIndexJobs(1, { runIndex, workspaceId });
    assert.equal(requesterResult.failed, 1);
    assert.equal((await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: requesterJob.id } })).status, "FAILED");

    const staleRequesterRepo = await createTestRepo(`stale-requester-${suffix}`);
    await prisma.repository.update({ where: { id: staleRequesterRepo.id }, data: { syncUserId: ownerId } });
    const staleRequesterJob = await prisma.repositoryIndexJob.create({
      data: { workspaceId, repositoryId: staleRequesterRepo.id, requestedByUserId: adminId, kind: "WORKSPACE_REINDEX", status: "PROCESSING", startedAt: new Date(Date.now() - 31 * 60 * 1000) },
    });
    assert.equal((await recoverStaleIndexJobs()).failed, 1);
    assert.equal((await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: staleRequesterJob.id } })).status, "FAILED");

    const syncRepo = await createTestRepo(`sync-removed-${suffix}`);
    await prisma.repository.update({ where: { id: syncRepo.id }, data: { syncUserId: memberId } });
    const syncJob = await prisma.repositoryIndexJob.create({
      data: { workspaceId, repositoryId: syncRepo.id, requestedByUserId: ownerId, kind: "WORKSPACE_REINDEX", createdAt: new Date("2000-01-01T00:00:00.000Z") },
    });
    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId: memberId } } });
    const syncResult = await processQueuedIndexJobs(1, { runIndex, workspaceId });
    assert.equal(syncResult.failed, 1);
    assert.equal((await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: syncJob.id } })).status, "FAILED");
    assert.equal(runIndexCalls, 0, "the worker must not begin external indexing after either authorization subject leaves");

    const staleSyncJob = await prisma.repositoryIndexJob.create({
      data: { workspaceId, repositoryId: syncRepo.id, requestedByUserId: ownerId, kind: "WORKSPACE_REINDEX", status: "PROCESSING", startedAt: new Date(Date.now() - 31 * 60 * 1000) },
    });
    assert.equal((await recoverStaleIndexJobs()).failed, 1);
    assert.equal((await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: staleSyncJob.id } })).status, "FAILED");

    const deletedWorkspaceId = `pg_deleted_ws_${suffix}`;
    const deletedWorkspace = await prisma.workspace.create({
      data: {
        id: deletedWorkspaceId,
        name: `Deleted Job Workspace ${suffix}`,
        slug: `deleted-job-${suffix}`,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });
    const deletedRepo = await prisma.repository.create({
      data: { workspaceId: deletedWorkspace.id, provider: "GITHUB", owner: "pg-test", name: `deleted-job-${suffix}`, fullName: `pg-test/deleted-job-${suffix}`, defaultBranch: "main", visibility: "PRIVATE", syncUserId: ownerId },
    });
    const deletedJob = await prisma.repositoryIndexJob.create({
      data: { workspaceId: deletedWorkspace.id, repositoryId: deletedRepo.id, requestedByUserId: ownerId, kind: "WORKSPACE_REINDEX", createdAt: new Date("2000-01-01T00:00:00.000Z") },
    });
    const deletedResult = await processQueuedIndexJobs(1, {
      workspaceId: deletedWorkspace.id,
      runIndex: async () => {
        await deleteWorkspace(ownerId, deletedWorkspace.id);
        return { status: "INDEXED" } as never;
      },
    });
    assert.equal(deletedResult.completed, 0);
    assert.equal(deletedResult.failed, 0, "a deleted workspace removes its queued job without reporting a fake failed write");
    assert.equal(await prisma.repositoryIndexJob.findUnique({ where: { id: deletedJob.id } }), null);
    assert.equal(await prisma.repositoryIndexJob.count({ where: { workspaceId: deletedWorkspace.id } }), 0);
  });
});
