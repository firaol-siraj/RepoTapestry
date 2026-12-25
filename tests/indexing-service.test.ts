import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  GraphChangeType,
  GraphEdgeType,
  GraphEntityType,
  GraphNodeKind,
  IndexingStatus,
  RepositoryProvider,
  RepositoryVisibility,
  WorkspaceRole,
} from "../src/generated/prisma/client";
import type { ParsedRepositorySnapshot } from "../src/lib/parsing/graph-types";
import { LocalFilesystemSnapshotStore } from "../src/lib/indexing/snapshot-store";
import { IngestionCancelledError, ServiceError } from "../src/lib/services/errors";
import {
  indexWorkspaceRepository,
  listRepositoryRevisions,
  recoverStuckIndexingLock,
} from "../src/lib/services/indexing-service";
import type { prisma } from "../src/lib/prisma";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    shell: false,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Indexer Test",
      GIT_AUTHOR_EMAIL: "indexer@repotapestry.local",
      GIT_COMMITTER_NAME: "Indexer Test",
      GIT_COMMITTER_EMAIL: "indexer@repotapestry.local",
    },
  });
  return stdout.trim();
}

interface DbState {
  members: Array<{
    id: string;
    workspaceId: string;
    userId: string;
    role: WorkspaceRole;
  }>;
  repositories: Array<{
    id: string;
    workspaceId: string;
    provider: RepositoryProvider;
    externalId: string | null;
    owner: string;
    name: string;
    fullName: string;
    defaultBranch: string;
    trackedBranchOverride?: string | null;
    visibility: RepositoryVisibility;
    indexingStatus: IndexingStatus;
    indexingHeartbeatAt: Date | null;
    currentRevisionId: string | null;
    lastIndexedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }>;
  revisions: Array<{
    id: string;
    repositoryId: string;
    commitSha: string;
    branch: string | null;
    message: string | null;
    authorName: string | null;
    authorEmail: string | null;
    committedAt: Date | null;
    indexingStatus: IndexingStatus;
    indexedAt: Date | null;
    errorMessage: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>;
  graphNodes: Array<{
    id: string;
    repositoryId: string;
    externalKey: string;
    kind: GraphNodeKind;
    name: string;
    qualifiedName: string;
    filePath: string;
    language: string;
    startLine: number | null;
    endLine: number | null;
    startColumn: number | null;
    endColumn: number | null;
    signature: string | null;
    contentHash: string | null;
    metadata: unknown;
    createdAt: Date;
    updatedAt: Date;
  }>;
  graphEdges: Array<{
    id: string;
    repositoryId: string;
    sourceNodeId: string;
    targetNodeId: string;
    type: GraphEdgeType;
    metadata: unknown;
    createdAt: Date;
    updatedAt: Date;
  }>;
  graphChanges: Array<{
    id: string;
    repositoryId: string;
    revisionId: string;
    nodeId: string | null;
    entityType: GraphEntityType;
    entityKey: string;
    changeType: GraphChangeType;
    beforeState: unknown;
    afterState: unknown;
    createdAt: Date;
  }>;
  graphSnapshots: Array<{
    id: string;
    repositoryId: string;
    revisionId: string;
    storageKey: string;
    format: string;
    checksum: string | null;
    nodeCount: number;
    edgeCount: number;
    byteSize: bigint | null;
    metadata: unknown;
    createdAt: Date;
  }>;
}

function createInMemoryIndexingDb(
  initial: Partial<DbState> = {},
  options: { failTransaction?: boolean; failAfterCommit?: boolean } = {},
) {
  let seq = 1;
  const state: DbState = {
    members: [...(initial.members ?? [])],
    repositories: [...(initial.repositories ?? [])],
    revisions: [...(initial.revisions ?? [])],
    graphNodes: [...(initial.graphNodes ?? [])],
    graphEdges: [...(initial.graphEdges ?? [])],
    graphChanges: [...(initial.graphChanges ?? [])],
    graphSnapshots: [...(initial.graphSnapshots ?? [])],
  };

  function makeExecutor(s: DbState) {
    return {
      $queryRaw: async () => [],
      workspaceMember: {
        findUnique: async ({
          where,
        }: {
          where: { workspaceId_userId: { workspaceId: string; userId: string } };
        }) => {
          const { workspaceId, userId } = where.workspaceId_userId;
          return (
            s.members.find(
              (m) => m.workspaceId === workspaceId && m.userId === userId,
            ) ?? null
          );
        },
      },
      repository: {
        findUnique: async ({
          where,
        }: {
          where: { id_workspaceId: { id: string; workspaceId: string } };
        }) => {
          const { id, workspaceId } = where.id_workspaceId;
          const repository = (
            s.repositories.find(
              (r) => r.id === id && r.workspaceId === workspaceId,
            ) ?? null
          );
          return repository ? { ...repository } : null;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: {
            id?: string;
            workspaceId?: string;
            indexingStatus?: IndexingStatus | { not: IndexingStatus };
            indexingHeartbeatAt?: { not: null; lt: Date };
          };
          data: Partial<DbState["repositories"][number]>;
        }) => {
          let count = 0;
          for (const repo of s.repositories) {
            if (where.id && repo.id !== where.id) continue;
            if (where.workspaceId && repo.workspaceId !== where.workspaceId) continue;
            if (typeof where.indexingStatus === "string") {
              if (repo.indexingStatus !== where.indexingStatus) continue;
            } else if (
              where.indexingStatus &&
              "not" in where.indexingStatus &&
              repo.indexingStatus === where.indexingStatus.not
            ) {
              continue;
            }
            if (where.indexingHeartbeatAt) {
              if (
                !repo.indexingHeartbeatAt ||
                repo.indexingHeartbeatAt.getTime() >=
                  where.indexingHeartbeatAt.lt.getTime()
              ) {
                continue;
              }
            }
            Object.assign(repo, data, { updatedAt: new Date() });
            count++;
          }
          return { count };
        },
        update: async ({
          where,
          data,
        }: {
          where: { id_workspaceId: { id: string; workspaceId: string } };
          data: Partial<DbState["repositories"][number]>;
        }) => {
          const repo = s.repositories.find(
            (r) =>
              r.id === where.id_workspaceId.id &&
              r.workspaceId === where.id_workspaceId.workspaceId,
          );
          if (!repo) throw new Error("Repository not found");
          Object.assign(repo, data, { updatedAt: new Date() });
          return repo;
        },
      },
      repositoryRevision: {
        findUnique: async ({
          where,
          include,
        }: {
          where: { repositoryId_commitSha: { repositoryId: string; commitSha: string } };
          include?: { graphSnapshots?: unknown };
        }) => {
          const { repositoryId, commitSha } = where.repositoryId_commitSha;
          const rev =
            s.revisions.find(
              (r) => r.repositoryId === repositoryId && r.commitSha === commitSha,
            ) ?? null;
          if (!rev) return null;
          if (include?.graphSnapshots) {
            return {
              ...rev,
              graphSnapshots: s.graphSnapshots.filter(
                (snap) => snap.revisionId === rev.id,
              ),
            };
          }
          return rev;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const now = new Date();
          const rev = {
            id: `rev_${seq++}`,
            repositoryId: data.repositoryId as string,
            commitSha: data.commitSha as string,
            branch: (data.branch as string | null) ?? null,
            message: (data.message as string | null) ?? null,
            authorName: (data.authorName as string | null) ?? null,
            authorEmail: (data.authorEmail as string | null) ?? null,
            committedAt: (data.committedAt as Date | null) ?? null,
            indexingStatus: (data.indexingStatus as IndexingStatus) ?? "PENDING",
            indexedAt: null,
            errorMessage: null,
            createdAt: now,
            updatedAt: now,
          };
          s.revisions.push(rev);
          return rev;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<DbState["revisions"][number]>;
        }) => {
          const rev = s.revisions.find((r) => r.id === where.id);
          if (!rev) throw new Error("Revision not found");
          Object.assign(rev, data, { updatedAt: new Date() });
          return rev;
        },
        count: async ({ where }: { where: { repositoryId: string } }) =>
          s.revisions.filter((r) => r.repositoryId === where.repositoryId).length,
        findMany: async ({
          where,
          skip = 0,
          take = 20,
        }: {
          where: { repositoryId: string };
          skip?: number;
          take?: number;
        }) => {
          const matching = s.revisions
            .filter((r) => r.repositoryId === where.repositoryId)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          return matching.slice(skip, skip + take).map((rev) => ({
            ...rev,
            graphChanges: s.graphChanges
              .filter((c) => c.revisionId === rev.id)
              .map((c) => ({ changeType: c.changeType })),
            graphSnapshots: s.graphSnapshots
              .filter((snap) => snap.revisionId === rev.id)
              .slice(0, 1)
              .map((snap) => ({
                id: snap.id,
                nodeCount: snap.nodeCount,
                edgeCount: snap.edgeCount,
                createdAt: snap.createdAt,
              })),
          }));
        },
      },
      graphNode: {
        findMany: async ({ where }: { where: { repositoryId: string } }) =>
          s.graphNodes.filter((n) => n.repositoryId === where.repositoryId),
        createManyAndReturn: async ({
          data,
        }: {
          data: Array<Record<string, unknown>>;
        }) => {
          const now = new Date();
          const created: Array<{ id: string; externalKey: string }> = [];
          for (const item of data) {
            const node = {
              id: `node_${seq++}`,
              repositoryId: item.repositoryId as string,
              externalKey: item.externalKey as string,
              kind: item.kind as GraphNodeKind,
              name: item.name as string,
              qualifiedName: item.qualifiedName as string,
              filePath: item.filePath as string,
              language: item.language as string,
              startLine: (item.startLine as number | null) ?? null,
              endLine: (item.endLine as number | null) ?? null,
              startColumn: (item.startColumn as number | null) ?? null,
              endColumn: (item.endColumn as number | null) ?? null,
              signature: (item.signature as string | null) ?? null,
              contentHash: (item.contentHash as string | null) ?? null,
              metadata: item.metadata ?? null,
              createdAt: now,
              updatedAt: now,
            };
            s.graphNodes.push(node);
            created.push({ id: node.id, externalKey: node.externalKey });
          }
          return created;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<DbState["graphNodes"][number]>;
        }) => {
          const node = s.graphNodes.find((n) => n.id === where.id);
          if (!node) throw new Error("Node not found");
          Object.assign(node, data, { updatedAt: new Date() });
          return node;
        },
        deleteMany: async ({
          where,
        }: {
          where: { repositoryId: string; externalKey: { in: string[] } };
        }) => {
          const toDeleteIds = new Set(
            s.graphNodes
              .filter(
                (n) =>
                  n.repositoryId === where.repositoryId &&
                  where.externalKey.in.includes(n.externalKey),
              )
              .map((n) => n.id),
          );
          s.graphNodes = s.graphNodes.filter((n) => !toDeleteIds.has(n.id));
          s.graphEdges = s.graphEdges.filter(
            (e) =>
              !toDeleteIds.has(e.sourceNodeId) &&
              !toDeleteIds.has(e.targetNodeId),
          );
          return { count: toDeleteIds.size };
        },
      },
      graphEdge: {
        findMany: async ({ where }: { where: { repositoryId: string } }) =>
          s.graphEdges.filter((e) => e.repositoryId === where.repositoryId),
        deleteMany: async ({
          where,
        }: {
          where: {
            repositoryId: string;
            OR?: Array<{
              sourceNodeId: string;
              targetNodeId: string;
              type: GraphEdgeType;
            }>;
          };
        }) => {
          const before = s.graphEdges.length;
          const clauses = where.OR ?? [];
          s.graphEdges = s.graphEdges.filter((e) => {
            if (e.repositoryId !== where.repositoryId) return true;
            return !clauses.some(
              (c) =>
                e.sourceNodeId === c.sourceNodeId &&
                e.targetNodeId === c.targetNodeId &&
                e.type === c.type,
            );
          });
          return { count: before - s.graphEdges.length };
        },
        createMany: async ({
          data,
        }: {
          data: Array<Record<string, unknown>>;
        }) => {
          const now = new Date();
          for (const item of data) {
            s.graphEdges.push({
              id: `edge_${seq++}`,
              repositoryId: item.repositoryId as string,
              sourceNodeId: item.sourceNodeId as string,
              targetNodeId: item.targetNodeId as string,
              type: item.type as GraphEdgeType,
              metadata: item.metadata ?? null,
              createdAt: now,
              updatedAt: now,
            });
          }
          return { count: data.length };
        },
      },
      graphChange: {
        deleteMany: async ({ where }: { where: { revisionId: string } }) => {
          const before = s.graphChanges.length;
          s.graphChanges = s.graphChanges.filter(
            (c) => c.revisionId !== where.revisionId,
          );
          return { count: before - s.graphChanges.length };
        },
        createMany: async ({
          data,
        }: {
          data: Array<Record<string, unknown>>;
        }) => {
          const now = new Date();
          for (const item of data) {
            s.graphChanges.push({
              id: `chg_${seq++}`,
              repositoryId: item.repositoryId as string,
              revisionId: item.revisionId as string,
              nodeId: (item.nodeId as string | null) ?? null,
              entityType: item.entityType as GraphEntityType,
              entityKey: item.entityKey as string,
              changeType: item.changeType as GraphChangeType,
              beforeState: item.beforeState ?? null,
              afterState: item.afterState ?? null,
              createdAt: now,
            });
          }
          return { count: data.length };
        },
      },
      graphSnapshot: {
        findUnique: async ({
          where,
        }: {
          where: { storageKey: string };
        }) =>
          s.graphSnapshots.find((sn) => sn.storageKey === where.storageKey) ??
          null,
        deleteMany: async ({ where }: { where: { revisionId: string } }) => {
          const before = s.graphSnapshots.length;
          s.graphSnapshots = s.graphSnapshots.filter(
            (sn) => sn.revisionId !== where.revisionId,
          );
          return { count: before - s.graphSnapshots.length };
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const snap = {
            id: `snaprec_${seq++}`,
            repositoryId: data.repositoryId as string,
            revisionId: data.revisionId as string,
            storageKey: data.storageKey as string,
            format: (data.format as string) ?? "json",
            checksum: (data.checksum as string | null) ?? null,
            nodeCount: data.nodeCount as number,
            edgeCount: data.edgeCount as number,
            byteSize: (data.byteSize as bigint | null) ?? null,
            metadata: data.metadata ?? null,
            createdAt: new Date(),
          };
          s.graphSnapshots.push(snap);
          return snap;
        },
      },
    };
  }

  const root = {
    ...makeExecutor(state),
    $transaction: async <T>(
      fn: (tx: ReturnType<typeof makeExecutor>) => Promise<T>,
    ): Promise<T> => {
      if (options.failTransaction) {
        throw new Error("Simulated database transaction failure");
      }
      const cloned: DbState = {
        members: state.members.map((m) => ({ ...m })),
        repositories: state.repositories.map((r) => ({ ...r })),
        revisions: state.revisions.map((r) => ({ ...r })),
        graphNodes: state.graphNodes.map((n) => ({ ...n })),
        graphEdges: state.graphEdges.map((e) => ({ ...e })),
        graphChanges: state.graphChanges.map((c) => ({ ...c })),
        graphSnapshots: state.graphSnapshots.map((sn) => ({ ...sn })),
      };
      const result = await fn(makeExecutor(cloned));
      Object.assign(state, cloned);
      if (options.failAfterCommit && cloned.repositories.some((repo) => repo.indexingStatus === "READY")) {
        throw new Error("Simulated post-commit connection drop");
      }
      return result;
    },
  };

  return {
    db: root as unknown as typeof prisma,
    state,
  };
}

describe("indexing-service", () => {
  it("performs initial indexing, incremental indexing, idempotent re-indexing, and protects historical READY revisions (A -> B -> A)", async () => {
    const repoDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-idx-repo-"),
    );
    const snapDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-idx-snap-"),
    );

    try {
      await git(repoDir, ["init", "-b", "main"]);
      await fs.mkdir(path.join(repoDir, "src"), { recursive: true });
      await fs.writeFile(
        path.join(repoDir, "src", "a.ts"),
        "export function alpha(): number { return 1; }\n",
      );
      await git(repoDir, ["add", "."]);
      await git(repoDir, ["commit", "-m", "Commit A"]);
      const commitA = await git(repoDir, ["rev-parse", "HEAD"]);

      const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
      const { db, state } = createInMemoryIndexingDb({
        members: [
          { id: "m1", workspaceId: "ws_1", userId: "admin_1", role: "ADMIN" },
          { id: "m2", workspaceId: "ws_1", userId: "member_1", role: "MEMBER" },
          { id: "m3", workspaceId: "ws_2", userId: "admin_1", role: "OWNER" },
        ],
        repositories: [
          {
            id: "repo_1",
            workspaceId: "ws_1",
            provider: "GITHUB",
            externalId: "100",
            owner: "acme",
            name: "app",
            fullName: "acme/app",
            defaultBranch: "main",
            visibility: "PRIVATE",
            indexingStatus: "PENDING",
            indexingHeartbeatAt: null,
            currentRevisionId: null,
            lastIndexedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      });

      // 1. Initial indexing (Commit A)
      const firstResult = await indexWorkspaceRepository(
        "admin_1",
        "ws_1",
        "repo_1",
        {},
        {
          db,
          snapshotStore,
          checkoutSource: { type: "local", localPath: repoDir },
        },
      );

      assert.equal(firstResult.status, "INDEXED");
      assert.equal(firstResult.revision.indexingStatus, "READY");
      assert.equal(state.repositories[0].indexingStatus, "READY");
      assert.equal(state.repositories[0].indexingHeartbeatAt, null);
      assert.equal(
        state.repositories[0].currentRevisionId,
        firstResult.revision.id,
      );

      // 2. Unchanged commit re-indexing is idempotent
      const unchangedResult = await indexWorkspaceRepository(
        "admin_1",
        "ws_1",
        "repo_1",
        {},
        {
          db,
          snapshotStore,
          checkoutSource: { type: "local", localPath: repoDir },
        },
      );
      assert.equal(unchangedResult.status, "UNCHANGED");
      assert.equal(state.repositories[0].indexingHeartbeatAt, null);

      // 3. Subsequent commit (Commit B)
      await fs.writeFile(
        path.join(repoDir, "src", "a.ts"),
        "export function alpha(): number { return 2; }\n",
      );
      await fs.writeFile(
        path.join(repoDir, "src", "b.ts"),
        'import { alpha } from "./a";\nexport function beta(): number { return alpha(); }\n',
      );
      await git(repoDir, ["add", "."]);
      await git(repoDir, ["commit", "-m", "Commit B"]);

      const secondResult = await indexWorkspaceRepository(
        "admin_1",
        "ws_1",
        "repo_1",
        {},
        {
          db,
          snapshotStore,
          checkoutSource: { type: "local", localPath: repoDir },
        },
      );
      assert.equal(secondResult.status, "INDEXED");
      assert.equal(state.revisions.length, 2);
      assert.equal(state.graphSnapshots.length, 2);
      const revAChangeCount = state.graphChanges.filter(
        (c) => c.revisionId === firstResult.revision.id,
      ).length;

      // 4. Re-indexing historical Commit A while on Commit B -> 409 CONFLICT
      await assert.rejects(
        () =>
          indexWorkspaceRepository(
            "admin_1",
            "ws_1",
            "repo_1",
            { ref: commitA },
            {
              db,
              snapshotStore,
              checkoutSource: { type: "local", localPath: repoDir },
            },
          ),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "CONFLICT" &&
          err.statusCode === 409,
      );

      // Repository remains on B in READY state, A's history & snapshots untouched
      assert.equal(state.repositories[0].indexingStatus, "READY");
      assert.equal(state.repositories[0].indexingHeartbeatAt, null);
      assert.equal(
        state.repositories[0].currentRevisionId,
        secondResult.revision.id,
      );
      assert.equal(state.revisions.length, 2);
      assert.equal(state.graphSnapshots.length, 2);
      assert.equal(
        state.graphChanges.filter(
          (c) => c.revisionId === firstResult.revision.id,
        ).length,
        revAChangeCount,
      );

      // 5. MEMBER can read revisions; cross-workspace returns 404
      const history = await listRepositoryRevisions(
        "member_1",
        "ws_1",
        "repo_1",
        { page: 1, perPage: 10 },
        db,
      );
      assert.equal(history.revisions.length, 2);

      await assert.rejects(
        () => listRepositoryRevisions("admin_1", "ws_2", "repo_1", {}, db),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.code === "NOT_FOUND" &&
          err.statusCode === 404,
      );
    } finally {
      await fs.rm(repoDir, { recursive: true, force: true });
      await fs.rm(snapDir, { recursive: true, force: true });
    }
  });

  it("cleans up uncommitted snapshot on rollback and preserves committed snapshot on post-commit transport error", async () => {
    const snapDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-idx-snap-commit-"),
    );

    try {
      const snapshotStore = new LocalFilesystemSnapshotStore(snapDir);
      const makeRepo = () => ({
        id: "repo_1",
        workspaceId: "ws_1",
        provider: "GITHUB" as const,
        externalId: "100",
        owner: "acme",
        name: "app",
        fullName: "acme/app",
        defaultBranch: "main",
        visibility: "PRIVATE" as const,
        indexingStatus: "PENDING" as const,
        indexingHeartbeatAt: null,
        currentRevisionId: null,
        lastIndexedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const emptyParsed = async () => ({
        metadata: {
          commitSha: "deadbeef1234567",
          branch: "main",
          requestedRef: "main",
          isDetachedHead: false,
          message: "Test",
          authorName: "Tester",
          authorEmail: "tester@example.com",
          committedAt: new Date(),
          rootDir: "/tmp/unused",
        },
        discoveredFileCount: 1,
        skippedFiles: [],
        truncated: false,
        diagnostics: [],
        graph: {
          nodes: [],
          edges: [],
          stats: {
            nodeCount: 0,
            edgeCount: 0,
            deduplicatedNodeCount: 0,
            deduplicatedEdgeCount: 0,
            droppedDanglingEdgeCount: 0,
          },
        },
      });

      // Case A: Lock-claim transaction fails -> no lock was acquired and no snapshot is written.
      const rollbackDb = createInMemoryIndexingDb(
        {
          members: [
            { id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" },
          ],
          repositories: [makeRepo()],
        },
        { failTransaction: true },
      );

      await assert.rejects(() =>
        indexWorkspaceRepository(
          "owner_1",
          "ws_1",
          "repo_1",
          {},
          {
            db: rollbackDb.db,
            snapshotStore,
            checkoutSource: { type: "local", localPath: "/tmp/unused" },
            checkoutAndParse: emptyParsed,
          },
        ),
      );
      assert.equal(rollbackDb.state.repositories[0].indexingStatus, "PENDING");
      assert.equal(rollbackDb.state.repositories[0].indexingHeartbeatAt, null);
      assert.equal((await fs.readdir(snapDir)).length, 0);

      // Case B: Transaction commits in DB, then transport fails -> snapshot file MUST be preserved
      const postCommitDb = createInMemoryIndexingDb(
        {
          members: [
            { id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" },
          ],
          repositories: [makeRepo()],
        },
        { failAfterCommit: true },
      );

      await assert.rejects(() =>
        indexWorkspaceRepository(
          "owner_1",
          "ws_1",
          "repo_1",
          {},
          {
            db: postCommitDb.db,
            snapshotStore,
            checkoutSource: { type: "local", localPath: "/tmp/unused" },
            checkoutAndParse: emptyParsed,
          },
        ),
      );
      assert.equal(postCommitDb.state.graphSnapshots.length, 1);
      const files = await fs.readdir(snapDir);
      assert.equal(files.length, 1);
      assert.equal(files[0], postCommitDb.state.graphSnapshots[0].storageKey);
    } finally {
      await fs.rm(snapDir, { recursive: true, force: true });
    }
  });

  it("enforces heartbeat-based crash recovery authorization and concurrency", async () => {
    const now = new Date("2026-12-11T12:00:00.000Z");
    const staleHeartbeat = new Date(now.getTime() - 10 * 60 * 1000);
    const freshHeartbeat = new Date(now.getTime() - 30 * 1000);

    const { db, state } = createInMemoryIndexingDb({
      members: [
        { id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" },
        { id: "m2", workspaceId: "ws_1", userId: "admin_1", role: "ADMIN" },
        { id: "m3", workspaceId: "ws_1", userId: "member_1", role: "MEMBER" },
      ],
      repositories: [
        {
          id: "repo_stale_owner",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "1",
          owner: "acme",
          name: "stale1",
          fullName: "acme/stale1",
          defaultBranch: "main",
          visibility: "PRIVATE",
          indexingStatus: "INDEXING",
          indexingHeartbeatAt: staleHeartbeat,
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "repo_stale_admin",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "2",
          owner: "acme",
          name: "stale2",
          fullName: "acme/stale2",
          defaultBranch: "main",
          visibility: "PRIVATE",
          indexingStatus: "INDEXING",
          indexingHeartbeatAt: staleHeartbeat,
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "repo_fresh",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "3",
          owner: "acme",
          name: "fresh",
          fullName: "acme/fresh",
          defaultBranch: "main",
          visibility: "PRIVATE",
          indexingStatus: "INDEXING",
          indexingHeartbeatAt: freshHeartbeat,
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "repo_null_hb",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "4",
          owner: "acme",
          name: "nullhb",
          fullName: "acme/nullhb",
          defaultBranch: "main",
          visibility: "PRIVATE",
          indexingStatus: "INDEXING",
          indexingHeartbeatAt: null,
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    // MEMBER cannot recover
    await assert.rejects(
      () =>
        recoverStuckIndexingLock(
          "member_1",
          "ws_1",
          "repo_stale_owner",
          { now },
          { db },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "FORBIDDEN" &&
        err.statusCode === 403,
    );

    // Fresh heartbeat cannot be cleared
    await assert.rejects(
      () =>
        recoverStuckIndexingLock(
          "owner_1",
          "ws_1",
          "repo_fresh",
          { now },
          { db },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CONFLICT" &&
        err.statusCode === 409,
    );

    // Missing heartbeat is rejected conservatively
    await assert.rejects(
      () =>
        recoverStuckIndexingLock(
          "owner_1",
          "ws_1",
          "repo_null_hb",
          { now },
          { db },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CONFLICT" &&
        err.statusCode === 409,
    );

    // OWNER recovers stale lock
    const ownerRec = await recoverStuckIndexingLock(
      "owner_1",
      "ws_1",
      "repo_stale_owner",
      { now },
      { db },
    );
    assert.equal(ownerRec.indexingStatus, "FAILED");
    assert.equal(state.repositories[0].indexingHeartbeatAt, null);

    // Concurrent / second recovery attempt fails with 409
    await assert.rejects(
      () =>
        recoverStuckIndexingLock(
          "owner_1",
          "ws_1",
          "repo_stale_owner",
          { now },
          { db },
        ),
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "CONFLICT" &&
        err.statusCode === 409,
    );

    // ADMIN recovers stale lock
    const adminRec = await recoverStuckIndexingLock(
      "admin_1",
      "ws_1",
      "repo_stale_admin",
      { now },
      { db },
    );
    assert.equal(adminRec.indexingStatus, "FAILED");
  });

  it("re-reads GitHub repository by externalId before indexing, rejects non-public, and updates identity", async () => {
    const snapDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-snap-gh-"));
    const now = new Date();
    const { db, state } = createInMemoryIndexingDb({
      members: [{ id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" }],
      repositories: [{
        id: "repo_gh",
        workspaceId: "ws_1",
        provider: "GITHUB",
        externalId: "4242",
        owner: "old-org",
        name: "old-name",
        fullName: "old-org/old-name",
        defaultBranch: "master",
        visibility: "PUBLIC",
        indexingStatus: "PENDING",
        indexingHeartbeatAt: null,
        currentRevisionId: null,
        lastIndexedAt: null,
        createdAt: now,
        updatedAt: now,
      }],
    });

    await assert.rejects(
      () =>
        indexWorkspaceRepository(
          "owner_1",
          "ws_1",
          "repo_gh",
          {},
          {
            db,
            snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
            getAccessToken: async () => "gho_token",
            githubClient: {
              listAccessibleRepositories: async () => { throw new Error("unused"); },
              getRepositoryByFullName: async () => { throw new Error("should use externalId"); },
              getRepositoryById: async (_token, externalId) => {
                assert.equal(externalId, "4242");
                return {
                  externalId: "4242",
                  owner: "old-org",
                  name: "old-name",
                  fullName: "old-org/old-name",
                  description: null,
                  visibility: "INTERNAL",
                  defaultBranch: "main",
                  url: "https://github.com/old-org/old-name",
                };
              },
            },
          },
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 403,
    );

    const parsed: ParsedRepositorySnapshot = {
      metadata: {
        commitSha: "abcdef1234567890abcdef1234567890abcdef12",
        branch: "main",
        requestedRef: "main",
        isDetachedHead: false,
        rootDir: "/tmp/unused",
        message: "init",
        authorName: "Test",
        authorEmail: "test@example.test",
        committedAt: now,
      },
      graph: {
        nodes: [{
          externalKey: "file:src/index.ts",
          kind: "FILE",
          name: "index.ts",
          qualifiedName: "src/index.ts",
          filePath: "src/index.ts",
          language: "typescript",
          startLine: 1,
          endLine: 1,
          startColumn: 0,
          endColumn: 0,
          signature: null,
          contentHash: null,
          metadata: null,
        }],
        edges: [],
        stats: { nodeCount: 1, edgeCount: 0, deduplicatedNodeCount: 0, deduplicatedEdgeCount: 0, droppedDanglingEdgeCount: 0 },
      },
      diagnostics: [],
      discoveredFileCount: 1,
      skippedFiles: [],
      truncated: false,
      searchFiles: [],
    };
    const res = await indexWorkspaceRepository(
      "owner_1",
      "ws_1",
      "repo_gh",
      {},
      {
        db,
        snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
        getAccessToken: async () => "gho_token",
        githubClient: {
          listAccessibleRepositories: async () => { throw new Error("unused"); },
          getRepositoryByFullName: async () => { throw new Error("should use externalId"); },
          getRepositoryById: async () => ({
            externalId: "4242",
            owner: "new-org",
            name: "new-name",
            fullName: "new-org/new-name",
            description: null,
            visibility: "PUBLIC",
            defaultBranch: "main",
            url: "https://github.com/new-org/new-name",
          }),
        },
        checkoutAndParse: async (source) => {
          assert.equal(source.type, "github");
          if (source.type === "github") {
            assert.equal(source.owner, "new-org");
            assert.equal(source.name, "new-name");
          }
          return parsed;
        },
      },
    );
    assert.equal(res.status, "INDEXED");
    assert.equal(state.repositories[0]?.indexingStatus, "READY");
  });

  it("marks repository FAILED with a safe reason when 0 TypeScript/JavaScript files exist and surfaces truncated flag", async () => {
    const snapDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-snap-empty-"));
    const now = new Date();
    const { db, state } = createInMemoryIndexingDb({
      members: [{ id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" }],
      repositories: [{
        id: "repo_empty",
        workspaceId: "ws_1",
        provider: "GITHUB",
        externalId: "100",
        owner: "acme",
        name: "docs-only",
        fullName: "acme/docs-only",
        defaultBranch: "main",
        visibility: "PUBLIC",
        indexingStatus: "PENDING",
        indexingHeartbeatAt: null,
        currentRevisionId: null,
        lastIndexedAt: null,
        createdAt: now,
        updatedAt: now,
      }],
    });

    const emptyParsed: ParsedRepositorySnapshot = {
      metadata: {
        commitSha: "1111111111111111111111111111111111111111",
        branch: "main",
        requestedRef: "main",
        isDetachedHead: false,
        rootDir: "/tmp/unused",
        message: "docs",
        authorName: "Test",
        authorEmail: "test@example.test",
        committedAt: now,
      },
      graph: {
        nodes: [],
        edges: [],
        stats: { nodeCount: 0, edgeCount: 0, deduplicatedNodeCount: 0, deduplicatedEdgeCount: 0, droppedDanglingEdgeCount: 0 },
      },
      diagnostics: [],
      discoveredFileCount: 0,
      skippedFiles: [],
      truncated: false,
      searchFiles: [],
    };
    await assert.rejects(
      () =>
        indexWorkspaceRepository(
          "owner_1",
          "ws_1",
          "repo_empty",
          {},
          {
            db,
            snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
            checkoutSource: { type: "local", localPath: "/tmp/unused" },
            checkoutAndParse: async () => emptyParsed,
          },
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 422,
    );
    assert.equal(state.repositories[0]?.indexingStatus, "FAILED");
    assert.match(String((state.repositories[0] as { indexingError?: string }).indexingError), /No TypeScript or JavaScript files/);

    const truncatedParsed: ParsedRepositorySnapshot = {
      metadata: {
        commitSha: "2222222222222222222222222222222222222222",
        branch: "main",
        requestedRef: "main",
        isDetachedHead: false,
        rootDir: "/tmp/unused",
        message: "big repo",
        authorName: "Test",
        authorEmail: "test@example.test",
        committedAt: now,
      },
      graph: {
        nodes: [{
          externalKey: "file:src/app.ts",
          kind: "FILE",
          name: "app.ts",
          qualifiedName: "src/app.ts",
          filePath: "src/app.ts",
          language: "typescript",
          startLine: 1,
          endLine: 1,
          startColumn: 0,
          endColumn: 0,
          signature: null,
          contentHash: null,
          metadata: null,
        }],
        edges: [],
        stats: { nodeCount: 1, edgeCount: 0, deduplicatedNodeCount: 0, deduplicatedEdgeCount: 0, droppedDanglingEdgeCount: 0 },
      },
      diagnostics: [],
      discoveredFileCount: 1,
      skippedFiles: [],
      truncated: true,
      searchFiles: [],
    };
    const truncatedRes = await indexWorkspaceRepository(
      "owner_1",
      "ws_1",
      "repo_empty",
      {},
      {
        db,
        snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
        checkoutSource: { type: "local", localPath: "/tmp/unused" },
        checkoutAndParse: async () => truncatedParsed,
      },
    );
    assert.equal(truncatedRes.truncated, true);
    assert.equal(state.repositories[0]?.indexingStatus, "READY");

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () =>
        indexWorkspaceRepository(
          "owner_1",
          "ws_1",
          "repo_empty",
          {},
          {
            db,
            snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
            checkoutSource: { type: "local", localPath: "/tmp/unused" },
            signal: controller.signal,
            checkoutAndParse: async () => truncatedParsed,
          },
        ),
      (err: unknown) => err instanceof IngestionCancelledError,
    );
    assert.equal(state.repositories[0]?.indexingStatus, "READY");
    assert.equal(state.repositories[0]?.indexingHeartbeatAt, null);
  });

  it("uses verified GitHub owner/name even when checkoutSource carries stale DB values, and respects trackedBranchOverride precedence", async () => {
    const snapDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-rename-"));
    try {
      const now = new Date("2026-12-23T00:00:00.000Z");
      const { db } = createInMemoryIndexingDb({
        members: [
          { id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" },
          { id: "m2", workspaceId: "ws_1", userId: "sync_1", role: "ADMIN" },
        ],
        repositories: [{
          id: "repo_renamed",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "4242",
          owner: "old-org",
          name: "old-name",
          fullName: "old-org/old-name",
          defaultBranch: "master",
          trackedBranchOverride: "release",
          visibility: "PUBLIC",
          indexingStatus: "PENDING",
          indexingHeartbeatAt: null,
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        }],
      });

      const capturedCheckouts: Array<{ owner: string; name: string; userId?: string | null; ref?: string }> = [];
      const mockGitHubClient = {
        listAccessibleRepositories: async () => { throw new Error("unused"); },
        getRepositoryByFullName: async () => { throw new Error("should use externalId"); },
        getRepositoryById: async () => ({
          externalId: "4242",
          owner: "new-org",
          name: "new-name",
          fullName: "new-org/new-name",
          description: null,
          visibility: "PUBLIC" as const,
          defaultBranch: "main",
          url: "https://github.com/new-org/new-name",
        }),
      };

      const makeParsed = (sha: string): ParsedRepositorySnapshot => ({
        metadata: {
          commitSha: sha,
          branch: "release",
          requestedRef: "release",
          isDetachedHead: false,
          rootDir: "/tmp/unused",
          message: "ok",
          authorName: "Dev",
          authorEmail: "dev@example.com",
          committedAt: now,
        },
        graph: {
          nodes: [{
            externalKey: "src/app.ts",
            kind: "FILE",
            name: "app.ts",
            qualifiedName: "src/app.ts",
            filePath: "src/app.ts",
            language: "typescript",
            startLine: 1,
            endLine: 1,
            startColumn: 0,
            endColumn: 0,
            signature: null,
            contentHash: null,
            metadata: null,
          }],
          edges: [],
          stats: { nodeCount: 1, edgeCount: 0, deduplicatedNodeCount: 0, deduplicatedEdgeCount: 0, droppedDanglingEdgeCount: 0 },
        },
        diagnostics: [],
        discoveredFileCount: 1,
        skippedFiles: [],
        truncated: false,
        searchFiles: [],
      });

      // 1. No explicit ref + trackedBranchOverride ("release") + stale checkoutSource ("old-org/old-name")
      await indexWorkspaceRepository("owner_1", "ws_1", "repo_renamed", {}, {
        db,
        snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
        getAccessToken: async () => "gho_token",
        githubClient: mockGitHubClient,
        checkoutSource: { type: "github", owner: "old-org", name: "old-name", userId: "sync_1" },
        checkoutAndParse: async (source, opts) => {
          assert.equal(source.type, "github");
          capturedCheckouts.push({ owner: source.owner, name: source.name, userId: source.userId, ref: opts?.checkout?.ref });
          return makeParsed("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        },
      });
      assert.deepEqual(capturedCheckouts[0], {
        owner: "new-org",
        name: "new-name",
        userId: "sync_1",
        ref: "release",
      });

      // 2. Explicit ref ("hotfix") overrides trackedBranchOverride ("release")
      await indexWorkspaceRepository("owner_1", "ws_1", "repo_renamed", { ref: "hotfix" }, {
        db,
        snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
        getAccessToken: async () => "gho_token",
        githubClient: mockGitHubClient,
        checkoutSource: { type: "github", owner: "old-org", name: "old-name", userId: "sync_1" },
        checkoutAndParse: async (source, opts) => {
          assert.equal(source.type, "github");
          capturedCheckouts.push({ owner: source.owner, name: source.name, userId: source.userId, ref: opts?.checkout?.ref });
          return makeParsed("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
        },
      });
      assert.equal(capturedCheckouts[1]?.ref, "hotfix");

      // 3. No explicit ref + no trackedBranchOverride -> uses verified GitHub defaultBranch ("main")
      const { db: dbNoOverride } = createInMemoryIndexingDb({
        members: [{ id: "m1", workspaceId: "ws_1", userId: "owner_1", role: "OWNER" }],
        repositories: [{
          id: "repo_default",
          workspaceId: "ws_1",
          provider: "GITHUB",
          externalId: "4242",
          owner: "old-org",
          name: "old-name",
          fullName: "old-org/old-name",
          defaultBranch: "master",
          trackedBranchOverride: null,
          visibility: "PUBLIC",
          indexingStatus: "PENDING",
          indexingHeartbeatAt: null,
          currentRevisionId: null,
          lastIndexedAt: null,
          createdAt: now,
          updatedAt: now,
        }],
      });
      await indexWorkspaceRepository("owner_1", "ws_1", "repo_default", {}, {
        db: dbNoOverride,
        snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
        getAccessToken: async () => "gho_token",
        githubClient: mockGitHubClient,
        checkoutAndParse: async (source, opts) => {
          assert.equal(source.type, "github");
          capturedCheckouts.push({ owner: source.owner, name: source.name, userId: source.userId, ref: opts?.checkout?.ref });
          return makeParsed("cccccccccccccccccccccccccccccccccccccccc");
        },
      });
      assert.equal(capturedCheckouts[2]?.ref, "main");

      // 4. Verify PERSISTING stage is emitted and skippedFileCount + truncationReason are preserved
      const emittedStages: string[] = [];
      const resWithTruncation = await indexWorkspaceRepository("owner_1", "ws_1", "repo_default", { ref: "feat-trunc" }, {
        db: dbNoOverride,
        snapshotStore: new LocalFilesystemSnapshotStore(snapDir),
        getAccessToken: async () => "gho_token",
        githubClient: mockGitHubClient,
        onProgress: (progress) => {
          emittedStages.push(progress.stage);
        },
        checkoutAndParse: async () => ({
          ...makeParsed("dddddddddddddddddddddddddddddddddddddddd"),
          discoveredFileCount: 3,
          skippedFiles: [
            { relativePath: "a.png", reason: "binary_file" },
            { relativePath: "big.ts", reason: "too_large" },
          ],
          truncated: true,
          truncationReason: "max_total_bytes_reached",
        }),
      });
      assert.ok(emittedStages.includes("persisting"));
      assert.equal(resWithTruncation.skippedFileCount, 2);
      assert.equal(resWithTruncation.truncationReason, "max_total_bytes_reached");
      assert.equal(resWithTruncation.truncated, true);
    } finally {
      await fs.rm(snapDir, { recursive: true, force: true });
    }
  });
});
