import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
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
import {
  cancelRepositoryIndexJob,
  enqueueManualIndexJob,
  getRepositoryIndexJob,
} from "../../src/lib/services/indexing-job-service";
import { processQueuedIndexJobs, recoverStaleIndexJobs } from "../../src/lib/services/indexing-maintenance-service";
import { importGitHubRepositoryAndEnqueue } from "../../src/lib/services/github-repository-service";
import { getDependencyGraphForWorkspace } from "../../src/lib/graph/dependency-graph-service";
import { deleteRepositoriesWithDependencies, deleteWorkspace } from "../../src/lib/services/workspace-service";
import { checkoutAndParseRepository } from "../../src/lib/parsing/repository-parse-service";

const execFileAsync = promisify(execFile);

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

  it("9. enqueues MANUAL jobs atomically, tracks progress, supports cancellation, and preserves READY snapshots on failure", async () => {
    const asyncWsId = `pg_async_ws_${suffix}`;
    await prisma.workspace.create({
      data: {
        id: asyncWsId,
        name: `Async Job WS ${suffix}`,
        slug: `async-job-${suffix}`,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });
    const repo = await prisma.repository.create({
      data: {
        workspaceId: asyncWsId,
        provider: "GITHUB",
        owner: "pg-test",
        name: `async-manual-job-${suffix}`,
        fullName: `pg-test/async-manual-job-${suffix}`,
        defaultBranch: "main",
        visibility: "PUBLIC",
        syncUserId: ownerId,
      },
    });
    createdRepoIds.push(repo.id);

    const [enqueueA, enqueueB] = await Promise.all([
      enqueueManualIndexJob(ownerId, asyncWsId, repo.id, { ref: "main" }),
      enqueueManualIndexJob(ownerId, asyncWsId, repo.id, { ref: "main" }),
    ]);
    assert.equal(enqueueA.job.id, enqueueB.job.id);
    assert.equal([enqueueA.deduplicated, enqueueB.deduplicated].filter(Boolean).length, 1);

    const observedPhases: string[] = [];
    const processed = await processQueuedIndexJobs(1, {
      workspaceId: asyncWsId,
      runIndex: async (_actor, _ws, _repoId, _input, deps) => {
        deps?.onProgress?.({ stage: "cloning" });
        observedPhases.push("cloning");
        deps?.onProgress?.({
          stage: "discovering",
          discovery: { discoveredFiles: 12, skippedFiles: 1, totalBytes: 1024 },
        });
        observedPhases.push("discovering");
        await new Promise((r) => setTimeout(r, 20));
        return indexWorkspaceRepository(ownerId, asyncWsId, repo.id, {}, {
          snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
          checkoutSource: { type: "local", localPath: "/tmp/unused" },
          onProgress: (p) => {
            observedPhases.push(p.stage);
            deps?.onProgress?.(p);
          },
          checkoutAndParse: async () => ({
            ...buildSyntheticSnapshot("1111111111111111111111111111111111111111", 100, 10),
            skippedFiles: [
              { relativePath: "img.png", reason: "binary_file" },
              { relativePath: "big.ts", reason: "too_large" },
              { relativePath: "over.ts", reason: "total_bytes_limit_reached" },
            ],
            truncated: true,
            truncationReason: "max_total_bytes_reached",
          }),
        });
      },
    });
    assert.equal(processed.completed, 1);
    assert.ok(observedPhases.includes("persisting"));

    const completedJob = await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: enqueueA.job.id } });
    assert.equal(completedJob.status, "COMPLETED");
    assert.equal(completedJob.phase, "COMPLETED");
    assert.equal(completedJob.commitSha, "1111111111111111111111111111111111111111");
    assert.equal(completedJob.processedFiles, 5);
    assert.equal(completedJob.skippedFilesCount, 3);
    assert.equal(completedJob.truncated, true);

    const savedSnapshot = await prisma.graphSnapshot.findFirstOrThrow({
      where: { repositoryId: repo.id },
      orderBy: { createdAt: "desc" },
    });
    assert.equal((savedSnapshot.metadata as Record<string, unknown>).truncationReason, "max_total_bytes_reached");
    assert.equal((savedSnapshot.metadata as Record<string, unknown>).skippedFileCount, 3);

    const readyRepoBeforeFailure = await prisma.repository.findUniqueOrThrow({ where: { id: repo.id } });
    assert.equal(readyRepoBeforeFailure.indexingStatus, "READY");
    assert.ok(readyRepoBeforeFailure.currentRevisionId);

    // Failed reindex must preserve the existing currentRevisionId
    const secondEnqueue = await enqueueManualIndexJob(ownerId, asyncWsId, repo.id, { ref: "main" });
    assert.equal(secondEnqueue.deduplicated, false);
    const failedRun = await processQueuedIndexJobs(1, {
      workspaceId: asyncWsId,
      runIndex: async () => {
        throw new ServiceError("BAD_REQUEST", 422, "No TypeScript or JavaScript files were found to index.");
      },
    });
    assert.equal(failedRun.failed, 1);
    const repoAfterFailure = await prisma.repository.findUniqueOrThrow({ where: { id: repo.id } });
    assert.equal(repoAfterFailure.currentRevisionId, readyRepoBeforeFailure.currentRevisionId);

    // Pending cancellation
    const thirdEnqueue = await enqueueManualIndexJob(ownerId, asyncWsId, repo.id, { ref: "main" });
    const cancelledJob = await cancelRepositoryIndexJob(ownerId, asyncWsId, repo.id, thirdEnqueue.job.id);
    assert.equal(cancelledJob.status, "CANCELLED");
    assert.equal(cancelledJob.phase, "CANCELLED");

    // Cross-workspace job access is rejected with 404
    const otherWsId = `pg_other_ws_${suffix}`;
    await prisma.workspace.create({
      data: {
        id: otherWsId,
        name: `Other WS ${suffix}`,
        slug: `other-ws-${suffix}`,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });
    await assert.rejects(
      () => getRepositoryIndexJob(ownerId, otherWsId, repo.id, completedJob.id),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );
    await prisma.workspace.delete({ where: { id: otherWsId } });
    await deleteWorkspace(ownerId, asyncWsId);
    const idx = createdRepoIds.indexOf(repo.id);
    if (idx !== -1) createdRepoIds.splice(idx, 1);
  });

  it("10. recovers stale PROCESSING jobs while preserving READY revisions and leaving fresh jobs on other repos untouched", async () => {
    const recoveryWsId = `pg_recovery_ws_${suffix}`;
    await prisma.workspace.create({
      data: {
        id: recoveryWsId,
        name: `Recovery WS ${suffix}`,
        slug: `recovery-ws-${suffix}`,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });
    const staleRepo = await prisma.repository.create({
      data: {
        workspaceId: recoveryWsId,
        provider: "GITHUB",
        owner: "pg-test",
        name: `stale-recovery-${suffix}`,
        fullName: `pg-test/stale-recovery-${suffix}`,
        defaultBranch: "main",
        visibility: "PUBLIC",
        syncUserId: ownerId,
      },
    });
    const freshRepo = await prisma.repository.create({
      data: {
        workspaceId: recoveryWsId,
        provider: "GITHUB",
        owner: "pg-test",
        name: `fresh-recovery-${suffix}`,
        fullName: `pg-test/fresh-recovery-${suffix}`,
        defaultBranch: "main",
        visibility: "PUBLIC",
        syncUserId: ownerId,
        indexingStatus: "INDEXING",
        indexingHeartbeatAt: new Date(),
      },
    });

    await indexWorkspaceRepository(ownerId, recoveryWsId, staleRepo.id, {}, {
      snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
      checkoutSource: { type: "local", localPath: "/tmp/unused" },
      checkoutAndParse: async () => buildSyntheticSnapshot("2222222222222222222222222222222222222222", 10, 2),
    });
    const readyBefore = await prisma.repository.findUniqueOrThrow({ where: { id: staleRepo.id } });
    assert.equal(readyBefore.indexingStatus, "READY");
    assert.ok(readyBefore.currentRevisionId);

    const staleStartedAt = new Date(Date.now() - 35 * 60 * 1000);
    await prisma.repository.update({
      where: { id: staleRepo.id },
      data: { indexingStatus: "INDEXING", indexingHeartbeatAt: staleStartedAt },
    });
    const staleJob = await prisma.repositoryIndexJob.create({
      data: {
        workspaceId: recoveryWsId,
        repositoryId: staleRepo.id,
        requestedByUserId: ownerId,
        kind: "MANUAL",
        status: "PROCESSING",
        phase: "PARSING",
        attemptCount: 1,
        startedAt: staleStartedAt,
      },
    });
    const freshJob = await prisma.repositoryIndexJob.create({
      data: {
        workspaceId: recoveryWsId,
        repositoryId: freshRepo.id,
        requestedByUserId: ownerId,
        kind: "MANUAL",
        status: "PROCESSING",
        phase: "CLONING",
        attemptCount: 1,
        startedAt: new Date(),
      },
    });

    const recovered = await recoverStaleIndexJobs();
    assert.equal(recovered.retried, 1);

    const updatedStaleJob = await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: staleJob.id } });
    assert.equal(updatedStaleJob.status, "PENDING");
    assert.equal(updatedStaleJob.phase, "QUEUED");
    assert.equal(updatedStaleJob.startedAt, null);

    const updatedStaleRepo = await prisma.repository.findUniqueOrThrow({ where: { id: staleRepo.id } });
    assert.equal(updatedStaleRepo.indexingStatus, "PENDING");
    assert.equal(updatedStaleRepo.indexingHeartbeatAt, null);
    assert.equal(updatedStaleRepo.currentRevisionId, readyBefore.currentRevisionId);

    const untouchedFreshJob = await prisma.repositoryIndexJob.findUniqueOrThrow({ where: { id: freshJob.id } });
    assert.equal(untouchedFreshJob.status, "PROCESSING");
    const untouchedFreshRepo = await prisma.repository.findUniqueOrThrow({ where: { id: freshRepo.id } });
    assert.equal(untouchedFreshRepo.indexingStatus, "INDEXING");

    await deleteWorkspace(ownerId, recoveryWsId);
  });

  it("11. imports public GitHub URLs atomically with a queued job, prevents duplicates, and executes without OAuth", async () => {
    const urlWsId = `pg_url_ws_${suffix}`;
    await prisma.workspace.create({
      data: {
        id: urlWsId,
        name: `URL Import WS ${suffix}`,
        slug: `url-import-${suffix}`,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });

    const unauthenticatedGetToken = async () => {
      throw new ServiceError("BAD_REQUEST", 400, "No GitHub account linked.");
    };
    const publicGitHubClient = {
      listAccessibleRepositories: async () => {
        throw new Error("unused");
      },
      getRepositoryById: async () => {
        throw new Error("unused");
      },
      getRepositoryByFullName: async (token: string | null, owner: string, name: string) => {
        assert.equal(token, null);
        return {
          externalId: `70107786_${suffix}`,
          owner,
          name,
          fullName: `${owner}/${name}`,
          description: null,
          visibility: "PUBLIC" as const,
          defaultBranch: "canary",
          url: `https://github.com/${owner}/${name}`,
        };
      },
    };

    const imported = await importGitHubRepositoryAndEnqueue(
      ownerId,
      urlWsId,
      { url: "https://github.com/vercel/next.js" },
      { getAccessToken: unauthenticatedGetToken, githubClient: publicGitHubClient },
    );

    assert.equal(imported.repository.fullName, "vercel/next.js");
    assert.equal(imported.repository.defaultBranch, "canary");
    assert.equal(imported.job.status, "PENDING");
    assert.equal(imported.job.phase, "QUEUED");
    assert.equal(imported.deduplicated, false);

    const dbRepo = await prisma.repository.findUniqueOrThrow({ where: { id: imported.repository.id } });
    assert.equal(dbRepo.syncUserId, null);

    const polledJob = await getRepositoryIndexJob(
      ownerId,
      urlWsId,
      imported.repository.id,
      imported.job.id,
      prisma,
      {
        skipCache: true,
        getAccessToken: unauthenticatedGetToken,
        githubClient: {
          listAccessibleRepositories: async () => { throw new Error("unused"); },
          getRepositoryByFullName: async () => { throw new Error("unused"); },
          getRepositoryById: async (token) => {
            assert.equal(token, null);
            return {
              externalId: `70107786_${suffix}`,
              owner: "vercel",
              name: "next.js",
              fullName: "vercel/next.js",
              description: null,
              visibility: "PUBLIC",
              defaultBranch: "canary",
              url: "https://github.com/vercel/next.js",
            };
          },
        },
      },
    );
    assert.equal(polledJob.id, imported.job.id);

    // Duplicate import in the same workspace returns 409 Conflict
    await assert.rejects(
      () =>
        importGitHubRepositoryAndEnqueue(
          ownerId,
          urlWsId,
          { url: "https://github.com/vercel/next.js.git" },
          { getAccessToken: unauthenticatedGetToken, githubClient: publicGitHubClient },
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 409,
    );

    // Private repo without OAuth is rejected with 401
    await assert.rejects(
      () =>
        importGitHubRepositoryAndEnqueue(
          ownerId,
          urlWsId,
          { url: "https://github.com/acme/private-repo" },
          {
            getAccessToken: unauthenticatedGetToken,
            githubClient: {
              ...publicGitHubClient,
              getRepositoryByFullName: async () => ({
                externalId: `9999_${suffix}`,
                owner: "acme",
                name: "private-repo",
                fullName: "acme/private-repo",
                description: null,
                visibility: "PRIVATE",
                defaultBranch: "main",
                url: "https://github.com/acme/private-repo",
              }),
            },
          },
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 401,
    );

    // Worker claims and runs public URL-imported job with syncUserId === null
    let seenCheckoutUserId: string | null | undefined = "sentinel";
    const processed = await processQueuedIndexJobs(1, {
      workspaceId: urlWsId,
      runIndex: async (_actor, _ws, _repoId, _input, deps) => {
        seenCheckoutUserId = deps?.checkoutSource?.type === "github" ? deps.checkoutSource.userId : "not-github";
        return indexWorkspaceRepository(ownerId, urlWsId, imported.repository.id, {}, {
          snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
          checkoutSource: { type: "local", localPath: "/tmp/unused" },
          checkoutAndParse: async () => buildSyntheticSnapshot("3333333333333333333333333333333333333333", 12, 3),
        });
      },
    });
    assert.equal(processed.completed, 1);
    assert.equal(seenCheckoutUserId, null);

    await deleteWorkspace(ownerId, urlWsId);
  });

  it("12. serializes concurrent duplicate GitHub URL imports without duplicate repositories or jobs", async () => {
    const raceWorkspaceId = `pg_url_race_ws_${suffix}`;
    await prisma.workspace.create({
      data: {
        id: raceWorkspaceId,
        name: `URL Import Race WS ${suffix}`,
        slug: `url-import-race-${suffix}`,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });

    let lookupCount = 0;
    let releaseLookups!: () => void;
    const bothLookupsStarted = new Promise<void>((resolve) => {
      releaseLookups = resolve;
    });
    const raceGitHubClient = {
      listAccessibleRepositories: async () => { throw new Error("unused"); },
      getRepositoryById: async () => { throw new Error("unused"); },
      getRepositoryByFullName: async (token: string | null, owner: string, name: string) => {
        assert.equal(token, null);
        lookupCount += 1;
        if (lookupCount === 2) releaseLookups();
        await bothLookupsStarted;
        return {
          externalId: `race-${suffix}`,
          owner,
          name,
          fullName: `${owner}/${name}`,
          description: null,
          visibility: "PUBLIC" as const,
          defaultBranch: "main",
          url: `https://github.com/${owner}/${name}`,
        };
      },
    };
    const importOnce = () =>
      importGitHubRepositoryAndEnqueue(
        ownerId,
        raceWorkspaceId,
        { url: "https://github.com/acme/url-import-race" },
        { getAccessToken: async () => { throw new ServiceError("BAD_REQUEST", 400, "No GitHub account linked."); }, githubClient: raceGitHubClient },
      );

    try {
      const outcomes = await Promise.allSettled([importOnce(), importOnce()]);
      assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
      const rejected = outcomes.find((outcome) => outcome.status === "rejected");
      assert.ok(rejected && rejected.status === "rejected");
      assert.ok(rejected.reason instanceof ServiceError);
      assert.equal(rejected.reason.statusCode, 409);
      assert.equal(await prisma.repository.count({ where: { workspaceId: raceWorkspaceId } }), 1);
      assert.equal(await prisma.repositoryIndexJob.count({ where: { workspaceId: raceWorkspaceId } }), 1);
    } finally {
      await deleteWorkspace(ownerId, raceWorkspaceId);
    }
  });

  it("13. indexes a real local TypeScript repository and persists exports/imports/calls across re-index", async () => {
    const repo = await createTestRepo("source-fixture-" + suffix);
    const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-source-fixture-"));
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
    const git = async (...args: string[]) => execFileAsync("git", args, {
      cwd: fixtureDir,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 1024 * 1024,
    });
    try {
      await git("init", "-b", "main");
      await fs.mkdir(path.join(fixtureDir, "src"), { recursive: true });
      await fs.writeFile(path.join(fixtureDir, "tsconfig.json"), JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } },
      }));
      await fs.writeFile(path.join(fixtureDir, "src", "math.ts"), "export function double(value: number): number { return value * 2; }\n");
      await fs.writeFile(path.join(fixtureDir, "src", "index.ts"), "import { double } from '@/math';\nexport function run() { return double(2); }\n");
      await fs.writeFile(path.join(fixtureDir, "src", "barrel.ts"), "export { run as execute } from './index';\n");
      await git("add", "src", "tsconfig.json");
      await git("-c", "user.name=RepoTapestry fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "first source fixture");

      const first = await indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutSource: { type: "local", localPath: fixtureDir },
        checkoutAndParse: checkoutAndParseRepository,
      });
      assert.equal(first.status, "INDEXED");
      assert.match(first.revision.commitSha, /^[0-9a-f]{40}$/);
      const persistedEdges = await prisma.graphEdge.findMany({
        where: { repositoryId: repo.id, type: { in: ["EXPORTS", "IMPORTS", "CALLS"] } },
        include: { sourceNode: true, targetNode: true },
      });
      assert.ok(persistedEdges.some((edge) => edge.type === "EXPORTS" && edge.sourceNode.qualifiedName === "src/barrel.ts" && edge.targetNode.name === "run"));
      assert.ok(persistedEdges.some((edge) => edge.type === "IMPORTS" && edge.sourceNode.qualifiedName === "src/index.ts" && edge.targetNode.qualifiedName === "src/math.ts"));
      assert.ok(persistedEdges.some((edge) => edge.type === "CALLS" && edge.targetNode.name === "double"));
      const firstNodeCount = await prisma.graphNode.count({ where: { repositoryId: repo.id } });

      await assert.rejects(() => indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutSource: { type: "local", localPath: fixtureDir },
        checkoutAndParse: async (source, options) => checkoutAndParseRepository(source, {
          ...options,
          parser: { maxTotalAstNodes: 1 },
        }),
      }));
      const preserved = await prisma.repository.findUniqueOrThrow({ where: { id: repo.id } });
      assert.equal(preserved.currentRevisionId, first.revision.id);
      assert.equal((await prisma.repositoryRevision.findUniqueOrThrow({ where: { id: first.revision.id } })).indexingStatus, "READY");
      assert.equal(await prisma.graphNode.count({ where: { repositoryId: repo.id } }), firstNodeCount);

      const unchanged = await indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutSource: { type: "local", localPath: fixtureDir },
        checkoutAndParse: checkoutAndParseRepository,
      });
      assert.equal(unchanged.status, "UNCHANGED");
      assert.equal(await prisma.graphNode.count({ where: { repositoryId: repo.id } }), firstNodeCount);

      await fs.writeFile(path.join(fixtureDir, "src", "math.ts"), "export function triple(value: number): number { return value * 3; }\n");
      await git("add", "src/math.ts");
      await git("-c", "user.name=RepoTapestry fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "change source fixture");
      const second = await indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutSource: { type: "local", localPath: fixtureDir },
        checkoutAndParse: checkoutAndParseRepository,
      });
      assert.equal(second.status, "INDEXED");
      assert.notEqual(second.revision.commitSha, first.revision.commitSha);
      assert.equal(await prisma.graphNode.count({ where: { repositoryId: repo.id, name: "triple" } }), 1);
      assert.equal(await prisma.graphNode.count({ where: { repositoryId: repo.id, name: "double" } }), 0);
      assert.ok(await prisma.graphSnapshot.findUnique({ where: { revisionId: second.revision.id } }));
    } finally {
      await fs.rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it("14. persists COMPONENT nodes, multi-site evidence, and serves authorized dependency-graph queries", async () => {
    const repo = await createTestRepo("dep-graph-" + suffix);
    const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-dep-graph-"));
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
    const git = async (...args: string[]) => execFileAsync("git", args, {
      cwd: fixtureDir,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 1024 * 1024,
    });

    try {
      await git("init", "-b", "main");
      await fs.mkdir(path.join(fixtureDir, "src"), { recursive: true });
      await fs.writeFile(
        path.join(fixtureDir, "src", "Badge.tsx"),
        "export const Badge = ({ label }: { label: string }) => <span>{label}</span>;\n",
      );
      await fs.writeFile(
        path.join(fixtureDir, "src", "Dashboard.tsx"),
        [
          "import { Badge } from './Badge';",
          "export default function Dashboard() {",
          "  return (",
          "    <div>",
          "      <Badge label='one' />",
          "      <Badge label='two' />",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );
      await git("add", "src");
      await git("-c", "user.name=RepoTapestry fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "tsx components");

      const indexed = await indexWorkspaceRepository(ownerId, workspaceId, repo.id, {}, {
        snapshotStore,
        checkoutSource: { type: "local", localPath: fixtureDir },
        checkoutAndParse: checkoutAndParseRepository,
      });
      assert.equal(indexed.status, "INDEXED");

      const mockRemoteRepo = {
        externalId: repo.externalId ?? "1",
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        description: null,
        visibility: "PUBLIC" as const,
        defaultBranch: "main",
        url: `https://github.com/${repo.fullName}`,
      };
      const allowAccess = {
        skipCache: true,
        getAccessToken: async () => "token",
        githubClient: {
          listAccessibleRepositories: async () => { throw new Error("unused"); },
          getRepositoryByFullName: async () => mockRemoteRepo,
          getRepositoryById: async () => mockRemoteRepo,
        },
      };

      const componentsRes = await getDependencyGraphForWorkspace(
        ownerId,
        workspaceId,
        repo.id,
        { kind: "COMPONENT" },
        allowAccess,
      );
      assert.equal(componentsRes.nodes.length, 2);
      const dashboardNode = componentsRes.nodes.find((n) => n.name === "Dashboard");
      const badgeNode = componentsRes.nodes.find((n) => n.name === "Badge");
      assert.ok(dashboardNode);
      assert.ok(badgeNode);

      const focused = await getDependencyGraphForWorkspace(
        ownerId,
        workspaceId,
        repo.id,
        { focusNodeId: dashboardNode.id, direction: "outgoing", depth: 1 },
        allowAccess,
      );
      const jsxEdge = focused.edges.find((e) => e.targetNodeId === badgeNode.id && e.type === "REFERENCES");
      assert.ok(jsxEdge);
      assert.equal(jsxEdge.confidence, "confirmed");
      assert.equal(jsxEdge.resolutionStatus, "resolved");
      assert.equal(jsxEdge.evidenceSites.length, 2);
      assert.equal(jsxEdge.sourceFilePath, "src/Dashboard.tsx");

      // Cross-workspace query must fail closed with 404
      await assert.rejects(
        () => getDependencyGraphForWorkspace(ownerId, `other_${workspaceId}`, repo.id, {}, allowAccess),
        (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
      );
    } finally {
      await fs.rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it("15. supports cursor pagination, certainty filters, focus truncation (>400 edges), and >=1500/2500 graph queries", async () => {
    const repo = await createTestRepo("dep-graph-scale-" + suffix);
    const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
    const mockRemoteRepo = {
      externalId: repo.externalId ?? "1",
      owner: repo.owner,
      name: repo.name,
      fullName: repo.fullName,
      description: null,
      visibility: "PUBLIC" as const,
      defaultBranch: "main",
      url: `https://github.com/${repo.fullName}`,
    };
    const allowAccess = {
      skipCache: true,
      getAccessToken: async () => "token",
      githubClient: {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryByFullName: async () => mockRemoteRepo,
        getRepositoryById: async () => mockRemoteRepo,
      },
    };

    const nodeCount = 1520;
    const nodes: ParsedGraphNode[] = Array.from({ length: nodeCount }, (_, idx) => ({
      externalKey: `src/file-${idx}.ts`,
      kind: "FILE" as const,
      name: `file-${idx}.ts`,
      qualifiedName: `src/file-${idx}.ts`,
      filePath: `src/file-${idx}.ts`,
      language: "typescript",
      startLine: 1,
      endLine: 10,
      startColumn: 1,
      endColumn: 1,
      signature: null,
      contentHash: `hash-${idx}`,
      metadata: null,
    }));

    const edges: ParsedGraphEdge[] = [];
    // 410 outgoing edges from node 0 (mixed confirmed/possible)
    for (let i = 1; i <= 410; i++) {
      edges.push({
        sourceExternalKey: nodes[0]!.externalKey,
        targetExternalKey: nodes[i]!.externalKey,
        type: "IMPORTS" as const,
        metadata: {
          confidence: i % 2 === 0 ? "confirmed" : "possible",
          resolutionStatus: "resolved",
          sourceFilePath: nodes[0]!.filePath,
          sourceLine: i,
        },
      });
    }
    // Remaining edges across other nodes to exceed 2,500 total edges
    for (let i = 411; i < nodeCount; i++) {
      edges.push({
        sourceExternalKey: nodes[i - 1]!.externalKey,
        targetExternalKey: nodes[i]!.externalKey,
        type: "IMPORTS" as const,
        metadata: {
          confidence: "confirmed",
          resolutionStatus: "resolved",
          sourceFilePath: nodes[i - 1]!.filePath,
          sourceLine: 1,
        },
      });
      edges.push({
        sourceExternalKey: nodes[i]!.externalKey,
        targetExternalKey: nodes[(i + 7) % nodeCount]!.externalKey,
        type: "CALLS" as const,
        metadata: {
          confidence: "inferred",
          resolutionStatus: "resolved",
          sourceFilePath: nodes[i]!.filePath,
          sourceLine: 2,
        },
      });
    }

    assert.ok(nodes.length >= 1500);
    assert.ok(edges.length >= 2500);

    const indexed = await indexWorkspaceRepository(
      ownerId,
      workspaceId,
      repo.id,
      {},
      {
        snapshotStore,
        checkoutSource: { type: "local", localPath: "/unused" },
        checkoutAndParse: async () => ({
          metadata: {
            commitSha: "c".repeat(40),
            branch: "main",
            requestedRef: "main",
            isDetachedHead: false,
            message: "Synthetic scale test",
            authorName: "PG Integration",
            authorEmail: "pg@repotapestry.local",
            committedAt: new Date("2026-12-11T12:00:00.000Z"),
            rootDir: "/tmp/synthetic",
          },
          discoveredFileCount: nodeCount,
          skippedFiles: [],
          truncated: false,
          diagnostics: [],
          files: [],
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
        }),
      },
    );
    assert.equal(indexed.status, "INDEXED");

    const page1 = await getDependencyGraphForWorkspace(
      ownerId,
      workspaceId,
      repo.id,
      { limit: 100 },
      allowAccess,
    );
    assert.equal(page1.summary.totalNodes, nodeCount);
    assert.ok(page1.summary.totalEdges >= 2500);
    assert.equal(page1.nodes.length, 100);
    assert.ok(page1.nextCursor);

    const page2 = await getDependencyGraphForWorkspace(
      ownerId,
      workspaceId,
      repo.id,
      { limit: 100, cursor: page1.nextCursor! },
      allowAccess,
    );
    assert.equal(page2.nodes.length, 100);
    assert.notEqual(page1.nodes[0]!.id, page2.nodes[0]!.id);

    const rootNode = page1.nodes.find((n) => n.externalKey === "src/file-0.ts");
    assert.ok(rootNode);

    const focusedFiltered = await getDependencyGraphForWorkspace(
      ownerId,
      workspaceId,
      repo.id,
      {
        focusNodeId: rootNode.id,
        direction: "outgoing",
        depth: 1,
        confidence: "confirmed",
        resolutionStatus: "resolved",
      },
      allowAccess,
    );
    assert.equal(focusedFiltered.summary.truncated, true);
    assert.ok(focusedFiltered.edges.every((e) => e.confidence === "confirmed" && e.resolutionStatus === "resolved"));
  });
});
