import "server-only";
import { prisma } from "@/lib/prisma";
import {
  defaultGitHubClient,
  getAuthenticatedGitHubUser,
  type GitHubClient,
} from "@/lib/integrations/github-client";
import { ServiceError } from "@/lib/services/errors";
import {
  getGitHubAccessTokenForUser,
  getGitHubConnectionStatus,
} from "@/lib/services/github-integration-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import { isRepositoryOutOfDate } from "@/lib/repositories/freshness";
import { hasBroaderThanReadOnlyGitHubScopes } from "@/lib/settings/github-scopes";
import type { GitHubSettingsData, GitHubSettingsRepository } from "@/lib/settings/github-fixture";

const MAX_ACCESSIBLE_REPOSITORY_PAGES = 100;
const SMALL_LIST_LIMIT = 100;

export interface GitHubSettingsQuery {
  readonly query?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface GitHubSettingsServiceDeps {
  readonly db?: typeof prisma;
  readonly getAccessToken?: (userId: string) => Promise<string>;
  readonly getAuthenticatedUser?: typeof getAuthenticatedGitHubUser;
  readonly githubClient?: GitHubClient;
}

function authorizedAppUrl(): string | null {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  return clientId
    ? `https://github.com/settings/connections/applications/${encodeURIComponent(clientId)}`
    : null;
}

function requestedLimit(value: number | undefined, hasCursor: boolean): number {
  if (!hasCursor && value === undefined) return 5;
  if (!Number.isInteger(value) || !value || value < 1) return 100;
  return Math.min(100, value);
}

export async function getWorkspaceGitHubSettings(
  actorUserId: string,
  workspaceId: string,
  query: GitHubSettingsQuery = {},
  deps: GitHubSettingsServiceDeps = {},
): Promise<GitHubSettingsData> {
  const db = deps.db ?? prisma;
  const githubClient = deps.githubClient ?? defaultGitHubClient;
  const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
  const getAuthenticatedUser = deps.getAuthenticatedUser ?? getAuthenticatedGitHubUser;

  const membership = await requireSettingsWorkspaceMembership(
    actorUserId,
    workspaceId,
    db,
    "VIEW_SETTINGS",
  );

  const [workspace, repositories, accountStatus] = await Promise.all([
    db.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        name: true,
        slug: true,
        updatedAt: true,
        githubDisconnects: {
          where: { canceledAt: null, completedAt: null },
          orderBy: { requestedAt: "desc" },
          take: 1,
          select: { deleteAfter: true },
        },
      },
    }),
    db.repository.findMany({
      where: { workspaceId, provider: "GITHUB" },
      orderBy: [{ fullName: "asc" }, { id: "asc" }],
      select: {
        id: true,
        owner: true,
        name: true,
        fullName: true,
        externalId: true,
        visibility: true,
        defaultBranch: true,
        indexingStatus: true,
        lastCheckedHeadSha: true,
        currentRevision: { select: { commitSha: true } },
        evolutionCursors: {
          where: { lastSyncedAt: { not: null } },
          orderBy: { lastSyncedAt: "desc" },
          take: 1,
          select: { lastSyncedAt: true },
        },
      },
    }),
    getGitHubConnectionStatus(actorUserId, { db }),
  ]);

  if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");

  let state: GitHubSettingsData["connection"]["state"] = "NOT_CONNECTED";
  let login: string | null = null;
  let connectedAt: string | null = null;
  let scopes: readonly string[] = [];
  let repositoryAccessMessage: string | null = null;
  let readableRepositories: typeof repositories = [];

  if (accountStatus.account) {
    connectedAt = accountStatus.account.connectedAt;
    scopes = accountStatus.account.scopes;
    try {
      const token = await getAccessToken(actorUserId);
      const profile = await getAuthenticatedUser(token);
      login = profile.login;
      state = "CONNECTED";
      const accessibleIds = new Set<string>();
      const accessibleNames = new Set<string>();
      const candidateIds = new Set(repositories.map((repository) => repository.externalId).filter((id): id is string => Boolean(id)));
      const candidateNames = new Set(repositories.map((repository) => repository.fullName.toLowerCase()));
      let page = 1;
      while (page <= MAX_ACCESSIBLE_REPOSITORY_PAGES) {
        const result = await githubClient.listAccessibleRepositories(token, { page, perPage: 100 });
        for (const repository of result.repositories) {
          accessibleIds.add(repository.externalId);
          accessibleNames.add(repository.fullName.toLowerCase());
        }
        const allCandidatesFound = [...candidateIds].every((id) => accessibleIds.has(id))
          && [...candidateNames].every((name) => accessibleNames.has(name));
        if (!result.hasNextPage || allCandidatesFound) break;
        page = result.nextPage ?? page + 1;
      }
      if (page > MAX_ACCESSIBLE_REPOSITORY_PAGES) {
        throw new ServiceError("SERVICE_UNAVAILABLE", 503, "GitHub returned too many repository pages to verify access. Try again later.");
      }
      readableRepositories = repositories.filter((repository) =>
        (repository.externalId && accessibleIds.has(repository.externalId))
        || accessibleNames.has(repository.fullName.toLowerCase()),
      );
    } catch (error) {
      if (error instanceof ServiceError && error.statusCode === 401) {
        state = "NEEDS_RECONNECTION";
      } else if (error instanceof ServiceError && [403, 429, 502, 503].includes(error.statusCode)) {
        repositoryAccessMessage = error.message;
      } else {
        throw error;
      }
    }
  }

  const readableIds = new Set(readableRepositories.map((repository) => repository.id));
  const visibleRepositories = repositories.filter((repository) => readableIds.has(repository.id));
  const allRows: GitHubSettingsRepository[] = visibleRepositories.map((repository) => ({
    id: repository.id,
    fullName: repository.fullName,
    visibility: repository.visibility,
    defaultBranch: repository.defaultBranch,
    indexingStatus: repository.indexingStatus,
    // The indexer reports a heartbeat and state, but no completion percentage.
    indexingProgressPercent: null,
    isOutOfDate: isRepositoryOutOfDate(
      repository.currentRevision?.commitSha,
      repository.lastCheckedHeadSha,
    ),
  }));

  const normalizedQuery = query.query?.trim().toLocaleLowerCase() ?? "";
  const filteredRows = normalizedQuery
    ? allRows.filter((repository) => repository.fullName.toLocaleLowerCase().includes(normalizedQuery))
    : allRows;
  const limit = requestedLimit(query.limit, Boolean(query.cursor));
  const startIndex = query.cursor
    ? filteredRows.findIndex((repository) => repository.id === query.cursor) + 1
    : 0;
  if (query.cursor && startIndex === 0) {
    throw new ServiceError("BAD_REQUEST", 400, "Repository page cursor is invalid.");
  }
  const pageRows = filteredRows.slice(startIndex, startIndex + limit);
  const nextCursor = startIndex + limit < filteredRows.length
    ? pageRows.at(-1)?.id ?? null
    : null;
  const smallList = allRows.length <= SMALL_LIST_LIMIT ? allRows : null;
  const lastSyncedAt = visibleRepositories
    .flatMap((repository) => repository.evolutionCursors.map((cursor) => cursor.lastSyncedAt))
    .filter((value): value is Date => value !== null)
    .sort((left, right) => right.getTime() - left.getTime())[0] ?? null;
  const pendingDisconnect = workspace.githubDisconnects[0];

  return {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      role: membership.role,
      updatedAt: workspace.updatedAt.toISOString(),
    },
    connection: {
      configured: accountStatus.configured,
      state,
      login,
      connectedAt,
      lastSyncedAt: lastSyncedAt?.toISOString() ?? null,
      scopes,
      authorizedAppUrl: authorizedAppUrl(),
      repositoryAccessMessage,
      pendingDisconnect: pendingDisconnect ? { deleteAfter: pendingDisconnect.deleteAfter.toISOString() } : null,
    },
    repositories: {
      items: pageRows,
      allItems: smallList,
      totalCount: filteredRows.length,
      indexedCount: visibleRepositories.filter((repository) => repository.currentRevision !== null).length,
      nextCursor,
    },
    permissions: {
      canReconnect: true,
      canDisconnect: membership.role === "OWNER",
      broaderThanReadOnly: hasBroaderThanReadOnlyGitHubScopes(scopes),
    },
  };
}
