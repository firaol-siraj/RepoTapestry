import "server-only";
import type {
  IndexingStatus,
  Prisma,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  diffGraphs,
  type ComparableGraph,
  type GraphDiffSummary,
} from "@/lib/indexing/graph-diff";
import { resolveEffectiveIndexingSettings } from "@/lib/indexing/file-exclusions";
import {
  createDefaultSnapshotStore,
  type SnapshotStore,
} from "@/lib/indexing/snapshot-store";
import type {
  ParsedGraphEdge,
  ParsedGraphNode,
  ParsedRepositorySnapshot,
} from "@/lib/parsing/graph-types";
import type { SourceDiscoveryTruncationReason } from "@/lib/parsing/source-discovery-service";
import { buildModuleArchitectureGraph } from "@/lib/architecture/module-classifier";
import {
  checkoutAndParseRepository,
  type CheckoutAndParseOptions,
} from "@/lib/parsing/repository-parse-service";
import {
  defaultGitHubClient,
  type GitHubClient,
  type NormalizedGitHubRepository,
} from "@/lib/integrations/github-client";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import { isCancellationError, ServiceError, throwIfAborted } from "@/lib/services/errors";
import { lockWorkspaceForMutation, requireWorkspaceMembership } from "@/lib/services/workspace-service";
import type { GitCheckoutSource } from "@/lib/validation/git-checkout";
import {
  indexRepositorySchema,
  listRevisionsQuerySchema,
} from "@/lib/validation/indexing";

const INDEXING_TRANSACTION_OPTIONS = {
  timeout: 30_000,
  maxWait: 5_000,
} as const;

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_STALE_LOCK_MS = 5 * 60 * 1000;

// PostgreSQL bind-parameter-safe batch sizes:
// GraphNode create (~14 cols * 500 = 7,000 params), GraphEdge (~5 cols * 500 = 2,500 params),
// GraphChange (~8 cols * 500 = 4,000 params), Edge delete OR (~3 cols * 200 = 600 params).
const NODE_CREATE_BATCH_SIZE = 500;
const NODE_DELETE_BATCH_SIZE = 500;
const NODE_UPDATE_CONCURRENCY = 20;
const EDGE_DELETE_BATCH_SIZE = 200;
const EDGE_CREATE_BATCH_SIZE = 500;
const CHANGE_CREATE_BATCH_SIZE = 500;

export interface IndexRepositoryResult {
  readonly status: "INDEXED" | "UNCHANGED";
  readonly repositoryId: string;
  readonly revision: {
    readonly id: string;
    readonly commitSha: string;
    readonly branch: string | null;
    readonly message: string | null;
    readonly authorName: string | null;
    readonly authorEmail: string | null;
    readonly committedAt: string | null;
    readonly indexingStatus: IndexingStatus;
    readonly indexedAt: string | null;
  };
  readonly diffSummary: GraphDiffSummary;
  readonly snapshot: {
    readonly id: string;
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly checksum: string | null;
  } | null;
  readonly discoveredFileCount: number;
  readonly skippedFileCount?: number;
  readonly diagnosticCount: number;
  readonly truncated: boolean;
  readonly truncationReason?: SourceDiscoveryTruncationReason | null;
}

export interface RecoverIndexingLockResult {
  readonly repositoryId: string;
  readonly previousStatus: IndexingStatus;
  readonly indexingStatus: IndexingStatus;
  readonly recoveredAt: string;
}

export interface RepositoryRevisionListItem {
  readonly id: string;
  readonly commitSha: string;
  readonly branch: string | null;
  readonly message: string | null;
  readonly authorName: string | null;
  readonly authorEmail: string | null;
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
  readonly modules: readonly string[];
  readonly dependencyChangeCount: number;
  readonly snapshot: {
    readonly id: string;
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly createdAt: string;
  } | null;
}

export interface ListRepositoryRevisionsResult {
  readonly revisions: readonly RepositoryRevisionListItem[];
  readonly pagination: {
    readonly page: number;
    readonly perPage: number;
    readonly totalCount: number;
    readonly totalPages: number;
    readonly hasNextPage: boolean;
  };
}

export interface IndexingServiceDeps {
  readonly db?: typeof prisma;
  readonly snapshotStore?: SnapshotStore;
  readonly checkoutAndParse?: typeof checkoutAndParseRepository;
  readonly checkoutSource?: GitCheckoutSource;
  readonly getAccessToken?: (userId: string) => Promise<string>;
  readonly githubClient?: GitHubClient;
  readonly heartbeatIntervalMs?: number;
  readonly indexingSettings?: {
    readonly skipBuiltIns: boolean;
    readonly exclusionPatterns: string;
  };
  /** Rebuild a READY current revision after workspace indexing settings change. */
  readonly forceReindex?: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: CheckoutAndParseOptions["onProgress"];
}

function safeIndexingErrorMessage(error: unknown): string {
  if (error instanceof ServiceError) {
    return error.message.slice(0, 300);
  }
  return "Repository indexing failed. Check repository access and try again.";
}

async function authorizeIndexWrite(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  syncUserId: string | null,
) {
  await lockWorkspaceForMutation(tx, workspaceId);
  await requireWorkspaceMembership(tx, actorUserId, workspaceId, "INDEX_REPOSITORIES");
  if (syncUserId) {
    const syncMembership = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: syncUserId } },
      select: { id: true },
    });
    if (!syncMembership) {
      throw new ServiceError("FORBIDDEN", 403, "The assigned GitHub account is no longer a workspace member.");
    }
  }
  const currentRepository = await tx.repository.findUnique({
    where: { id_workspaceId: { id: repositoryId, workspaceId } },
  });
  if (!currentRepository) throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  if (!syncUserId && currentRepository.visibility !== "PUBLIC") {
    throw new ServiceError("FORBIDDEN", 403, "A connected GitHub workspace member is required to index a private repository.");
  }
  return currentRepository;
}

export interface RecoverIndexingLockOptions {
  readonly staleAfterMs?: number;
  readonly now?: Date;
}

function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (items.length === 0) {
    return [];
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function toJsonValue(
  value: Record<string, unknown> | null,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === null) {
    return undefined;
  }
  return value as Prisma.InputJsonValue;
}

function zeroDiffSummary(): GraphDiffSummary {
  return {
    addedNodes: 0,
    modifiedNodes: 0,
    deletedNodes: 0,
    addedEdges: 0,
    modifiedEdges: 0,
    deletedEdges: 0,
    totalChanges: 0,
    hasChanges: false,
  };
}

function mapExistingGraph(
  dbNodes: ReadonlyArray<{
    id: string;
    externalKey: string;
    kind: ParsedGraphNode["kind"];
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
    metadata: Prisma.JsonValue;
  }>,
  dbEdges: ReadonlyArray<{
    id: string;
    sourceNodeId: string;
    targetNodeId: string;
    type: ParsedGraphEdge["type"];
    metadata: Prisma.JsonValue;
  }>,
): {
  comparable: ComparableGraph;
  nodeIdByExternalKey: Map<string, string>;
} {
  const nodeIdByExternalKey = new Map<string, string>();
  const externalKeyByNodeId = new Map<string, string>();

  const nodes: ParsedGraphNode[] = dbNodes.map((n) => {
    nodeIdByExternalKey.set(n.externalKey, n.id);
    externalKeyByNodeId.set(n.id, n.externalKey);
    return {
      externalKey: n.externalKey,
      kind: n.kind,
      name: n.name,
      qualifiedName: n.qualifiedName,
      filePath: n.filePath,
      language: n.language,
      startLine: n.startLine,
      endLine: n.endLine,
      startColumn: n.startColumn,
      endColumn: n.endColumn,
      signature: n.signature,
      contentHash: n.contentHash,
      metadata:
        n.metadata && typeof n.metadata === "object" && !Array.isArray(n.metadata)
          ? (n.metadata as Record<string, unknown>)
          : null,
    };
  });

  const edges: ParsedGraphEdge[] = [];
  for (const e of dbEdges) {
    const sourceExternalKey = externalKeyByNodeId.get(e.sourceNodeId);
    const targetExternalKey = externalKeyByNodeId.get(e.targetNodeId);
    if (!sourceExternalKey || !targetExternalKey) {
      continue;
    }
    edges.push({
      sourceExternalKey,
      targetExternalKey,
      type: e.type,
      metadata:
        e.metadata && typeof e.metadata === "object" && !Array.isArray(e.metadata)
          ? (e.metadata as Record<string, unknown>)
          : null,
    });
  }

  return {
    comparable: { nodes, edges },
    nodeIdByExternalKey,
  };
}

async function safelyCleanupUncommittedSnapshot(
  db: typeof prisma,
  snapshotStore: SnapshotStore,
  storageKey: string,
): Promise<void> {
  try {
    const committedSnapshot = await db.graphSnapshot.findUnique({
      where: { storageKey },
      select: { id: true },
    });

    if (committedSnapshot) {
      // Transaction committed in PostgreSQL even though the caller saw an error; preserve file.
      return;
    }
  } catch (error) {
    console.warn(
      "[indexing] Skipping snapshot cleanup because DB verification failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return;
  }

  await snapshotStore.deleteSnapshot(storageKey).catch((error) => {
    console.warn(
      "[indexing] Failed to delete orphaned snapshot:",
      error instanceof Error ? error.message : "Unknown error",
    );
  });
}

/**
 * Orchestrates repository indexing: authorization, heartbeat-backed concurrency lock,
 * Git checkout & AST parse, graph diffing, external snapshot persistence, batched
 * transactional PostgreSQL updates, historical revision protection, and failure recovery.
 */
export async function indexWorkspaceRepository(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  rawInput: unknown = {},
  deps: IndexingServiceDeps = {},
): Promise<IndexRepositoryResult> {
  const input = indexRepositorySchema.parse(rawInput ?? {});
  const db = deps.db ?? prisma;
  const snapshotStore = deps.snapshotStore ?? createDefaultSnapshotStore();
  const checkoutAndParse = deps.checkoutAndParse ?? checkoutAndParseRepository;
  const heartbeatIntervalMs =
    deps.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;

  await requireWorkspaceMembership(db, actorUserId, workspaceId, "INDEX_REPOSITORIES");

  const repository = await db.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
  });

  if (!repository) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  if (repository.provider !== "GITHUB") {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "Only GitHub repositories can be indexed.",
    );
  }

  const workspaceSettings = deps.indexingSettings ?? (typeof db.workspace?.findUnique === "function"
    ? await db.workspace.findUnique({
        where: { id: workspaceId },
        select: { skipBuiltIns: true, exclusionPatterns: true },
      })
    : null);
  const effective = resolveEffectiveIndexingSettings(
    { skipBuiltIns: workspaceSettings?.skipBuiltIns ?? true, exclusionPatterns: workspaceSettings?.exclusionPatterns ?? "", autoIndexOnNewCommit: true },
    { autoIndexOverride: repository.autoIndexOverride, exclusionPatternsOverride: repository.exclusionPatternsOverride },
  );
  const effectiveSkipBuiltIns = effective.skipBuiltIns;
  const effectivePatterns = effective.exclusionPatterns;
  const designatedSyncUserId: string | null = deps.checkoutSource?.type === "github"
    ? (deps.checkoutSource.userId ?? null)
    : deps.checkoutSource?.type === "local"
      ? actorUserId
      : (repository.syncUserId ?? actorUserId);

  let resolvedAccessToken: string | null = null;
  let verifiedRemoteRepo: NormalizedGitHubRepository | null = null;
  if (deps.checkoutSource?.type !== "local" && (!deps.checkoutAndParse || deps.githubClient)) {
    const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
    const githubClient = deps.githubClient ?? defaultGitHubClient;
    if (designatedSyncUserId) {
      try {
        resolvedAccessToken = await getAccessToken(designatedSyncUserId);
      } catch (error) {
        if (
          !(
            error instanceof ServiceError &&
            (error.statusCode === 400 || error.statusCode === 401) &&
            repository.visibility === "PUBLIC"
          )
        ) {
          throw error;
        }
      }
    }
    verifiedRemoteRepo = repository.externalId && /^\d+$/.test(repository.externalId)
      ? await githubClient.getRepositoryById(resolvedAccessToken, repository.externalId)
      : await githubClient.getRepositoryByFullName(resolvedAccessToken, repository.owner, repository.name);
    if (verifiedRemoteRepo.visibility === "INTERNAL") {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "Internal GitHub repositories cannot be indexed.",
      );
    }
    if (verifiedRemoteRepo.visibility === "PRIVATE" && resolvedAccessToken === null) {
      throw new ServiceError(
        "FORBIDDEN",
        403,
        "A connected GitHub account is required to index a private repository.",
      );
    }
  }

  const effectiveOwner = verifiedRemoteRepo?.owner ?? repository.owner;
  const effectiveName = verifiedRemoteRepo?.name ?? repository.name;
  const effectiveDefaultBranch = verifiedRemoteRepo?.defaultBranch ?? repository.defaultBranch;
  const effectiveBranch = repository.trackedBranchOverride ?? effectiveDefaultBranch;

  const lockTimestamp = new Date();
  const lockResult = await db.$transaction(async (tx) => {
    const current = await authorizeIndexWrite(tx, actorUserId, workspaceId, repositoryId, designatedSyncUserId);
    const result = await tx.repository.updateMany({
      where: { id: repositoryId, workspaceId, indexingStatus: { not: "INDEXING" } },
      data: {
        indexingStatus: "INDEXING",
        indexingHeartbeatAt: lockTimestamp,
        indexingError: null,
        ...(verifiedRemoteRepo
          ? {
              externalId: verifiedRemoteRepo.externalId,
              owner: verifiedRemoteRepo.owner,
              name: verifiedRemoteRepo.name,
              fullName: `${verifiedRemoteRepo.owner}/${verifiedRemoteRepo.name}`.toLowerCase(),
              defaultBranch: verifiedRemoteRepo.defaultBranch,
              visibility: verifiedRemoteRepo.visibility,
            }
          : {}),
      },
    });
    return { count: result.count, previousIndexingStatus: current.indexingStatus };
  });

  if (lockResult.count === 0) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Repository indexing is already in progress.",
    );
  }

  const currentPreviousIndexingStatus = lockResult.previousIndexingStatus;
  let lockAcquired = true;
  let restorePreviousStatusOnError = false;
  let writtenSnapshotKey: string | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatInFlight = false;

  if (heartbeatIntervalMs > 0) {
    heartbeatTimer = setInterval(() => {
      if (heartbeatInFlight) return;
      heartbeatInFlight = true;
      void db.$transaction(async (tx) => {
        await authorizeIndexWrite(tx, actorUserId, workspaceId, repositoryId, designatedSyncUserId);
        return tx.repository.updateMany({ where: { id: repositoryId, workspaceId, indexingStatus: "INDEXING" }, data: { indexingHeartbeatAt: new Date() } });
      })
        .catch(() => {})
        .finally(() => {
          heartbeatInFlight = false;
        });
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  try {
    const source: GitCheckoutSource =
      deps.checkoutSource?.type === "local"
        ? deps.checkoutSource
        : {
            type: "github",
            owner: effectiveOwner,
            name: effectiveName,
            userId:
              verifiedRemoteRepo && resolvedAccessToken === null
                ? null
                : designatedSyncUserId,
          };

    throwIfAborted(deps.signal, "Repository indexing was cancelled.");
    const parsed: ParsedRepositorySnapshot = await checkoutAndParse(source, {
      checkout: {
        ref: input.ref ?? effectiveBranch,
      },
      discovery: { skipBuiltIns: effectiveSkipBuiltIns, exclusionPatterns: effectivePatterns },
      signal: deps.signal,
      onProgress: deps.onProgress,
    });

    if (parsed.discoveredFileCount === 0) {
      throw new ServiceError(
        "BAD_REQUEST",
        422,
        "No TypeScript or JavaScript files were found to index.",
      );
    }

    const existingRevision = await db.repositoryRevision.findUnique({
      where: {
        repositoryId_commitSha: {
          repositoryId,
          commitSha: parsed.metadata.commitSha,
        },
      },
      include: {
        graphSnapshots: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    });

    if (existingRevision && existingRevision.indexingStatus === "READY") {
      if (repository.currentRevisionId !== existingRevision.id) {
        restorePreviousStatusOnError = true;
        throw new ServiceError(
          "CONFLICT",
          409,
          "This commit has already been indexed as a historical revision and cannot be overwritten.",
        );
      }

      if (!deps.forceReindex) {
        await db.$transaction(async (tx) => {
          await authorizeIndexWrite(tx, actorUserId, workspaceId, repositoryId, designatedSyncUserId);
          await tx.repository.update({ where: { id_workspaceId: { id: repositoryId, workspaceId } }, data: { indexingStatus: "READY", indexingHeartbeatAt: null, indexingError: null, syncUserId: designatedSyncUserId } });
        });
        lockAcquired = false;

        const latestSnapshot = existingRevision.graphSnapshots[0] ?? null;
        const latestMetadata = latestSnapshot && "metadata" in latestSnapshot ? latestSnapshot.metadata : null;
        const latestTruncated = Boolean(
          latestMetadata && typeof latestMetadata === "object" && "truncated" in latestMetadata && latestMetadata.truncated === true,
        );
        const rawTruncationReason =
          latestMetadata && typeof latestMetadata === "object" && "truncationReason" in latestMetadata
            ? latestMetadata.truncationReason
            : null;
        const latestTruncationReason: SourceDiscoveryTruncationReason | null =
          rawTruncationReason === "max_files_reached" || rawTruncationReason === "max_total_bytes_reached" ||
          rawTruncationReason === "max_entries_reached" || rawTruncationReason === "max_depth_reached"
            ? rawTruncationReason
            : null;
        return {
          status: "UNCHANGED",
          repositoryId,
          revision: {
            id: existingRevision.id,
            commitSha: existingRevision.commitSha,
            branch: existingRevision.branch,
            message: existingRevision.message,
            authorName: existingRevision.authorName,
            authorEmail: existingRevision.authorEmail,
            committedAt: existingRevision.committedAt?.toISOString() ?? null,
            indexingStatus: existingRevision.indexingStatus,
            indexedAt: existingRevision.indexedAt?.toISOString() ?? null,
          },
          diffSummary: zeroDiffSummary(),
          snapshot: latestSnapshot
            ? {
                id: latestSnapshot.id,
                nodeCount: latestSnapshot.nodeCount,
                edgeCount: latestSnapshot.edgeCount,
                checksum: latestSnapshot.checksum,
              }
            : null,
          discoveredFileCount: parsed.discoveredFileCount,
          skippedFileCount: parsed.skippedFileCount ?? parsed.skippedFiles.length,
          diagnosticCount: parsed.diagnosticCount ?? parsed.diagnostics.length,
          truncated: latestTruncated,
          truncationReason: latestTruncationReason,
        };
      }

    }

    const [existingDbNodes, existingDbEdges] = await Promise.all([
      db.graphNode.findMany({
        where: { repositoryId },
        select: {
          id: true,
          externalKey: true,
          kind: true,
          name: true,
          qualifiedName: true,
          filePath: true,
          language: true,
          startLine: true,
          endLine: true,
          startColumn: true,
          endColumn: true,
          signature: true,
          contentHash: true,
          metadata: true,
        },
      }),
      db.graphEdge.findMany({
        where: { repositoryId },
        select: {
          id: true,
          sourceNodeId: true,
          targetNodeId: true,
          type: true,
          metadata: true,
        },
      }),
    ]);

    const { comparable: previousGraph, nodeIdByExternalKey } = mapExistingGraph(
      existingDbNodes,
      existingDbEdges,
    );
    const diff = diffGraphs(previousGraph, parsed.graph);

    throwIfAborted(deps.signal, "Repository indexing was cancelled.");
    deps.onProgress?.({ stage: "persisting" });

    const indexedAt = new Date();
    const snapshotMeta = await snapshotStore.writeSnapshot({
      schemaVersion: 1,
      repositoryId,
      commitSha: parsed.metadata.commitSha,
      branch: parsed.metadata.branch,
      generatedAt: indexedAt.toISOString(),
      nodes: parsed.graph.nodes,
      edges: parsed.graph.edges,
    });
    writtenSnapshotKey = snapshotMeta.storageKey;

    const persisted = await db.$transaction(async (tx) => {
      await authorizeIndexWrite(tx, actorUserId, workspaceId, repositoryId, designatedSyncUserId);
      const revision = existingRevision
        ? await tx.repositoryRevision.update({
            where: { id: existingRevision.id },
            data: {
              branch: parsed.metadata.branch,
              message: parsed.metadata.message,
              authorName: parsed.metadata.authorName,
              authorEmail: parsed.metadata.authorEmail,
              committedAt: parsed.metadata.committedAt,
              indexingStatus: "INDEXING",
              errorMessage: null,
            },
          })
        : await tx.repositoryRevision.create({
            data: {
              repositoryId,
              commitSha: parsed.metadata.commitSha,
              branch: parsed.metadata.branch,
              message: parsed.metadata.message,
              authorName: parsed.metadata.authorName,
              authorEmail: parsed.metadata.authorEmail,
              committedAt: parsed.metadata.committedAt,
              indexingStatus: "INDEXING",
            },
          });

      if (existingRevision) {
        await tx.graphChange.deleteMany({
          where: { revisionId: revision.id },
        });
        await tx.graphSnapshot.deleteMany({
          where: { revisionId: revision.id },
        });
      }

      const moduleGraph = buildModuleArchitectureGraph(
        parsed.graph.nodes,
        parsed.graph.edges,
      );

      const snapshotRecord = await tx.graphSnapshot.create({
        data: {
          repositoryId,
          revisionId: revision.id,
          storageKey: snapshotMeta.storageKey,
          format: snapshotMeta.format,
          checksum: snapshotMeta.checksum,
          nodeCount: parsed.graph.nodes.length,
          edgeCount: parsed.graph.edges.length,
          byteSize: BigInt(snapshotMeta.byteSize),
          metadata: {
            discoveredFileCount: parsed.discoveredFileCount,
            skippedFileCount: parsed.skippedFileCount ?? parsed.skippedFiles.length,
            diagnosticCount: parsed.diagnosticCount ?? parsed.diagnostics.length,
            truncated: parsed.truncated,
            truncationReason: parsed.truncationReason ?? null,
            skippedFilesOmittedCount: parsed.skippedFilesOmittedCount ?? 0,
            diagnosticsOmittedCount: parsed.diagnosticsOmittedCount ?? 0,
            moduleGraph: JSON.parse(JSON.stringify(moduleGraph)) as Prisma.InputJsonValue,
          },
        },
      });

      const resolvedNodeIds = new Map(nodeIdByExternalKey);

      // 1. Delete obsolete or modified edges in bounded batches before node mutations.
      const edgeDeleteFilters = [
        ...diff.edgeChanges.deleted,
        ...diff.edgeChanges.modified,
      ]
        .map((edgeChange) => {
          const sourceNodeId = resolvedNodeIds.get(
            edgeChange.edge.sourceExternalKey,
          );
          const targetNodeId = resolvedNodeIds.get(
            edgeChange.edge.targetExternalKey,
          );
          if (!sourceNodeId || !targetNodeId) {
            return null;
          }
          return {
            sourceNodeId,
            targetNodeId,
            type: edgeChange.edge.type,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      for (const batch of chunkArray(edgeDeleteFilters, EDGE_DELETE_BATCH_SIZE)) {
        await tx.graphEdge.deleteMany({
          where: {
            repositoryId,
            OR: batch,
          },
        });
      }

      // 2. Delete obsolete nodes in bounded batches (cascades any remaining incident edges).
      if (diff.nodeChanges.deleted.length > 0) {
        const deletedKeys = diff.nodeChanges.deleted.map((n) => n.entityKey);
        for (const keyBatch of chunkArray(deletedKeys, NODE_DELETE_BATCH_SIZE)) {
          await tx.graphNode.deleteMany({
            where: {
              repositoryId,
              externalKey: { in: keyBatch },
            },
          });
        }
        for (const key of deletedKeys) {
          resolvedNodeIds.delete(key);
        }
      }

      // 3. Update only genuinely modified nodes in bounded concurrent batches (preserving IDs).
      for (const modBatch of chunkArray(
        diff.nodeChanges.modified,
        NODE_UPDATE_CONCURRENCY,
      )) {
        await Promise.all(
          modBatch.map((mod) => {
            const existingNodeId = resolvedNodeIds.get(mod.entityKey);
            if (!existingNodeId) {
              return Promise.resolve();
            }
            return tx.graphNode.update({
              where: { id: existingNodeId },
              data: {
                kind: mod.node.kind,
                name: mod.node.name,
                qualifiedName: mod.node.qualifiedName,
                filePath: mod.node.filePath,
                language: mod.node.language,
                startLine: mod.node.startLine,
                endLine: mod.node.endLine,
                startColumn: mod.node.startColumn,
                endColumn: mod.node.endColumn,
                signature: mod.node.signature,
                contentHash: mod.node.contentHash,
                metadata: toJsonValue(mod.node.metadata),
              },
            });
          }),
        );
      }

      // 4. Create added nodes in bounded batches using createManyAndReturn.
      for (const addBatch of chunkArray(
        diff.nodeChanges.added,
        NODE_CREATE_BATCH_SIZE,
      )) {
        const createdNodes = await tx.graphNode.createManyAndReturn({
          data: addBatch.map((add) => ({
            repositoryId,
            externalKey: add.node.externalKey,
            kind: add.node.kind,
            name: add.node.name,
            qualifiedName: add.node.qualifiedName,
            filePath: add.node.filePath,
            language: add.node.language,
            startLine: add.node.startLine,
            endLine: add.node.endLine,
            startColumn: add.node.startColumn,
            endColumn: add.node.endColumn,
            signature: add.node.signature,
            contentHash: add.node.contentHash,
            metadata: toJsonValue(add.node.metadata),
          })),
          select: {
            id: true,
            externalKey: true,
          },
        });
        for (const created of createdNodes) {
          resolvedNodeIds.set(created.externalKey, created.id);
        }
      }

      // 5. Create added and modified edges in bounded batches.
      const edgesToCreate = [
        ...diff.edgeChanges.added,
        ...diff.edgeChanges.modified,
      ]
        .map((item) => {
          const sourceNodeId = resolvedNodeIds.get(item.edge.sourceExternalKey);
          const targetNodeId = resolvedNodeIds.get(item.edge.targetExternalKey);
          if (!sourceNodeId || !targetNodeId) {
            return null;
          }
          return {
            repositoryId,
            sourceNodeId,
            targetNodeId,
            type: item.edge.type,
            metadata: toJsonValue(item.edge.metadata),
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      for (const edgeBatch of chunkArray(edgesToCreate, EDGE_CREATE_BATCH_SIZE)) {
        await tx.graphEdge.createMany({
          data: edgeBatch,
          skipDuplicates: true,
        });
      }

      // 6. Record GraphChange entries for NODE and EDGE changes in bounded batches.
      const changesToCreate = diff.changes.map((change) => ({
        repositoryId,
        revisionId: revision.id,
        nodeId:
          change.entityType === "NODE" && change.changeType !== "DELETED"
            ? (resolvedNodeIds.get(change.entityKey) ?? null)
            : null,
        entityType: change.entityType,
        entityKey: change.entityKey,
        changeType: change.changeType,
        beforeState: toJsonValue(change.beforeState),
        afterState: toJsonValue(change.afterState),
      }));

      for (const changeBatch of chunkArray(
        changesToCreate,
        CHANGE_CREATE_BATCH_SIZE,
      )) {
        await tx.graphChange.createMany({
          data: changeBatch,
        });
      }

      // 7. Mark revision and repository READY and clear heartbeat.
      const readyRevision = await tx.repositoryRevision.update({
        where: { id: revision.id },
        data: {
          indexingStatus: "READY",
          indexedAt,
          errorMessage: null,
        },
      });

      const repositoryFileModel = (
        tx as unknown as {
          repositoryFile?: {
            deleteMany(args: { where: { repositoryId: string } }): Promise<unknown>;
            createMany(args: {
              data: ReadonlyArray<{
                repositoryId: string;
                commitSha: string;
                filePath: string;
                language: string;
                lineCount: number;
                byteSize: number;
                contentHash: string;
                content: string;
              }>;
            }): Promise<unknown>;
          };
        }
      ).repositoryFile;

      if (repositoryFileModel && parsed.searchFiles) {
        await repositoryFileModel.deleteMany({ where: { repositoryId } });
        const FILE_CREATE_BATCH_SIZE = 100;
        for (let i = 0; i < parsed.searchFiles.length; i += FILE_CREATE_BATCH_SIZE) {
          const batch = parsed.searchFiles.slice(i, i + FILE_CREATE_BATCH_SIZE);
          await repositoryFileModel.createMany({
            data: batch.map((file) => ({
              repositoryId,
              commitSha: parsed.metadata.commitSha,
              filePath: file.filePath,
              language: file.language,
              lineCount: file.lineCount,
              byteSize: file.byteSize,
              contentHash: file.contentHash,
              content: file.content,
            })),
          });
        }
      }

      await tx.repository.update({
        where: {
          id_workspaceId: {
            id: repositoryId,
            workspaceId,
          },
        },
        data: {
          indexingStatus: "READY",
          indexingHeartbeatAt: null,
          indexingError: null,
          currentRevisionId: readyRevision.id,
          lastIndexedAt: indexedAt,
          syncUserId: designatedSyncUserId,
          ...(parsed.searchFiles
            ? {
                contentIndexedAt: indexedAt,
                contentCommitSha: parsed.metadata.commitSha,
              }
            : {}),
        },
      });

      return {
        revision: readyRevision,
        snapshot: snapshotRecord,
      };
    }, INDEXING_TRANSACTION_OPTIONS);

    writtenSnapshotKey = null;
    lockAcquired = false;

    return {
      status: "INDEXED",
      repositoryId,
      revision: {
        id: persisted.revision.id,
        commitSha: persisted.revision.commitSha,
        branch: persisted.revision.branch,
        message: persisted.revision.message,
        authorName: persisted.revision.authorName,
        authorEmail: persisted.revision.authorEmail,
        committedAt: persisted.revision.committedAt?.toISOString() ?? null,
        indexingStatus: persisted.revision.indexingStatus,
        indexedAt: persisted.revision.indexedAt?.toISOString() ?? null,
      },
      diffSummary: diff.summary,
      snapshot: {
        id: persisted.snapshot.id,
        nodeCount: persisted.snapshot.nodeCount,
        edgeCount: persisted.snapshot.edgeCount,
        checksum: persisted.snapshot.checksum,
      },
      discoveredFileCount: parsed.discoveredFileCount,
      skippedFileCount: parsed.skippedFileCount ?? parsed.skippedFiles.length,
      diagnosticCount: parsed.diagnosticCount ?? parsed.diagnostics.length,
      truncated: parsed.truncated,
      truncationReason: parsed.truncationReason ?? null,
    };
  } catch (error) {
    if (writtenSnapshotKey) {
      await safelyCleanupUncommittedSnapshot(
        db,
        snapshotStore,
        writtenSnapshotKey,
      );
    }

    if (lockAcquired) {
      const cancelled = isCancellationError(error);
      const targetStatus: IndexingStatus =
        cancelled || restorePreviousStatusOnError
          ? currentPreviousIndexingStatus
          : "FAILED";
      const failureReason =
        !cancelled && targetStatus === "FAILED"
          ? safeIndexingErrorMessage(error)
          : null;
      await db.$transaction(async (tx) => {
        await authorizeIndexWrite(tx, actorUserId, workspaceId, repositoryId, designatedSyncUserId);
        await tx.repository.updateMany({
          where: { id: repositoryId, workspaceId, indexingStatus: "INDEXING" },
          data: {
            indexingStatus: targetStatus,
            indexingHeartbeatAt: null,
            ...(!cancelled && targetStatus === "FAILED"
              ? { indexingError: failureReason }
              : {}),
          },
        });
      })
        .catch(() => {});
    }

    throw error;
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
  }
}

/**
 * Explicitly recovers a genuinely stale `INDEXING` lock after a process crash.
 * Restricted to workspace OWNER/ADMIN members and refuses to clear active or unknown locks.
 */
export async function recoverStuckIndexingLock(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  options: RecoverIndexingLockOptions = {},
  deps: Pick<IndexingServiceDeps, "db"> = {},
): Promise<RecoverIndexingLockResult> {
  const db = deps.db ?? prisma;
  const staleAfterMs = Math.max(
    1_000,
    options.staleAfterMs ?? DEFAULT_STALE_LOCK_MS,
  );
  const now = options.now ?? new Date();
  const staleBefore = new Date(now.getTime() - staleAfterMs);

  await requireWorkspaceMembership(db, actorUserId, workspaceId, "INDEX_REPOSITORIES");

  const repository = await db.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
    select: {
      id: true,
      indexingStatus: true,
      indexingHeartbeatAt: true,
    },
  });

  if (!repository) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  if (repository.indexingStatus !== "INDEXING") {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Repository is not currently locked in INDEXING state.",
    );
  }

  if (!repository.indexingHeartbeatAt) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Indexing lock has no heartbeat timestamp and cannot be safely cleared.",
    );
  }

  if (repository.indexingHeartbeatAt.getTime() >= staleBefore.getTime()) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Repository indexing lock is still active with a fresh heartbeat.",
    );
  }

  const updated = await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    await requireWorkspaceMembership(tx, actorUserId, workspaceId, "INDEX_REPOSITORIES");
    return tx.repository.updateMany({
      where: { id: repositoryId, workspaceId, indexingStatus: "INDEXING", indexingHeartbeatAt: { not: null, lt: staleBefore } },
      data: { indexingStatus: "FAILED", indexingHeartbeatAt: null },
    });
  });

  if (updated.count === 0) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Indexing lock changed concurrently or is no longer stale.",
    );
  }

  return {
    repositoryId,
    previousStatus: "INDEXING",
    indexingStatus: "FAILED",
    recoveredAt: now.toISOString(),
  };
}

/**
 * Lists paginated revision history for a workspace repository without exposing
 * internal snapshot storage keys or filesystem paths.
 */
export async function listRepositoryRevisions(
  actorUserId: string,
  workspaceId: string,
  repositoryId: string,
  rawQuery: unknown = {},
  db: typeof prisma = prisma,
): Promise<ListRepositoryRevisionsResult> {
  const query = listRevisionsQuerySchema.parse(rawQuery);
  await requireWorkspaceMembership(db, actorUserId, workspaceId);

  const repository = await db.repository.findUnique({
    where: {
      id_workspaceId: {
        id: repositoryId,
        workspaceId,
      },
    },
    select: { id: true },
  });

  if (!repository) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const skip = (query.page - 1) * query.perPage;

  const [totalCount, rows] = await Promise.all([
    db.repositoryRevision.count({
      where: { repositoryId },
    }),
    db.repositoryRevision.findMany({
      where: { repositoryId },
      orderBy: [{ createdAt: "desc" }],
      skip,
      take: query.perPage,
      select: {
        id: true,
        commitSha: true,
        branch: true,
        message: true,
        authorName: true,
        authorEmail: true,
        committedAt: true,
        indexingStatus: true,
        indexedAt: true,
        errorMessage: true,
        createdAt: true,
        graphChanges: {
          select: {
            changeType: true,
            entityType: true,
            beforeState: true,
            afterState: true,
          },
        },
        graphSnapshots: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            nodeCount: true,
            edgeCount: true,
            createdAt: true,
          },
        },
      },
    }),
  ]);

  const revisions: RepositoryRevisionListItem[] = rows.map((row) => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    let dependencyChangeCount = 0;
    const modules = new Set<string>();
    for (const change of row.graphChanges) {
      if (change.changeType === "ADDED") added++;
      else if (change.changeType === "MODIFIED") modified++;
      else if (change.changeType === "DELETED") deleted++;

      if (change.entityType === "EDGE") dependencyChangeCount++;
      if (change.entityType === "NODE") {
        for (const value of [change.beforeState, change.afterState]) {
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const state = value as Record<string, unknown>;
          if (state.kind === "MODULE" && typeof state.name === "string") {
            modules.add(state.name);
          }
        }
      }
    }

    const latestSnapshot = row.graphSnapshots[0] ?? null;

    return {
      id: row.id,
      commitSha: row.commitSha,
      branch: row.branch,
      message: row.message,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      committedAt: row.committedAt?.toISOString() ?? null,
      indexingStatus: row.indexingStatus,
      indexedAt: row.indexedAt?.toISOString() ?? null,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt.toISOString(),
      changeCounts: {
        added,
        modified,
        deleted,
        total: added + modified + deleted,
      },
      modules: [...modules].sort((a, b) => a.localeCompare(b)),
      dependencyChangeCount,
      snapshot: latestSnapshot
        ? {
            id: latestSnapshot.id,
            nodeCount: latestSnapshot.nodeCount,
            edgeCount: latestSnapshot.edgeCount,
            createdAt: latestSnapshot.createdAt.toISOString(),
          }
        : null,
    };
  });

  const totalPages = Math.max(1, Math.ceil(totalCount / query.perPage));

  return {
    revisions,
    pagination: {
      page: query.page,
      perPage: query.perPage,
      totalCount,
      totalPages,
      hasNextPage: query.page < totalPages,
    },
  };
}
