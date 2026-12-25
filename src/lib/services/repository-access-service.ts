import "server-only";
import type { RepositoryVisibility } from "@/generated/prisma/enums";
import {
  defaultGitHubClient,
  type GitHubClient,
  type NormalizedGitHubRepository,
} from "@/lib/integrations/github-client";
import { ServiceError } from "@/lib/services/errors";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";

const ACCESS_CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedAccessEntry {
  readonly allowed: boolean;
  readonly revoked: boolean;
  readonly expiresAt: number;
}

const accessCache = new Map<string, CachedAccessEntry>();

export interface RepositoryAccessSubject {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly externalId?: string | null;
  readonly visibility?: RepositoryVisibility;
}

export interface RepositoryAccessDeps {
  readonly getAccessToken?: (userId: string) => Promise<string>;
  readonly githubClient?: GitHubClient;
  readonly now?: () => number;
  readonly skipCache?: boolean;
  /** Return only fresh per-user decisions already present in this process. */
  readonly cacheOnly?: boolean;
}

export interface FilterReadableResult<T extends RepositoryAccessSubject> {
  readonly repositories: T[];
  readonly githubAccessRevoked: boolean;
  readonly githubUnavailable: boolean;
  readonly cacheComplete: boolean;
}

function accessCacheKey(
  actorUserId: string,
  repository: RepositoryAccessSubject,
): string {
  return repository.externalId
    ? `${actorUserId}:id:${repository.externalId}`
    : `${actorUserId}:name:${repository.fullName.toLowerCase()}`;
}

function isTransientGitHubError(error: unknown): boolean {
  if (!(error instanceof ServiceError)) return true;
  return error.statusCode === 429 || error.statusCode >= 500;
}

export function clearRepositoryAccessCache(userId?: string): void {
  if (!userId) {
    accessCache.clear();
    return;
  }
  const prefix = `${userId}:`;
  for (const key of accessCache.keys()) {
    if (key.startsWith(prefix)) {
      accessCache.delete(key);
    }
  }
}

export async function canUserReadRepository(
  actorUserId: string,
  repository: RepositoryAccessSubject,
  deps: RepositoryAccessDeps = {},
): Promise<{ allowed: boolean; revoked: boolean; unavailable: boolean }> {
  const now = deps.now ?? Date.now;
  const cacheKey = accessCacheKey(actorUserId, repository);

  if (!deps.skipCache) {
    const cached = accessCache.get(cacheKey);
    if (cached && cached.expiresAt > now()) {
      return { allowed: cached.allowed, revoked: cached.revoked, unavailable: false };
    }
    if (deps.cacheOnly) {
      return { allowed: false, revoked: false, unavailable: false };
    }
  }

  const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
  const githubClient = deps.githubClient ?? defaultGitHubClient;

  let accessToken: string | null = null;
  try {
    accessToken = await getAccessToken(actorUserId);
  } catch (error) {
    const isRevokedOrMissing =
      error instanceof ServiceError &&
      (error.statusCode === 400 || error.statusCode === 401);
    if (repository.visibility === "PUBLIC" && isRevokedOrMissing) {
      // Public access must not depend on a user's optional OAuth connection.
      // Confirm visibility through GitHub's unauthenticated endpoint below.
      accessToken = null;
    } else {
      const unavailable = !isRevokedOrMissing && isTransientGitHubError(error);
      const entry: CachedAccessEntry = {
        allowed: false,
        revoked: isRevokedOrMissing,
        expiresAt: now() + ACCESS_CACHE_TTL_MS,
      };
      if (!deps.skipCache && !unavailable) {
        accessCache.set(cacheKey, entry);
      }
      return { allowed: false, revoked: isRevokedOrMissing, unavailable };
    }
  }

  try {
    const getRemoteRepository = (token: string | null) =>
      repository.externalId
        ? githubClient.getRepositoryById(token, repository.externalId)
        : githubClient.getRepositoryByFullName(
            token,
            repository.owner,
            repository.name,
          );

    let remoteRepo: NormalizedGitHubRepository;
    try {
      remoteRepo = await getRemoteRepository(accessToken);
    } catch (error) {
      const mayVerifyPublicWithoutToken =
        accessToken !== null &&
        repository.visibility === "PUBLIC" &&
        error instanceof ServiceError &&
        [401, 403, 404].includes(error.statusCode);
      if (!mayVerifyPublicWithoutToken) throw error;
      remoteRepo = await getRemoteRepository(null);
    }
    if (accessToken === null && remoteRepo.visibility !== "PUBLIC") {
      const entry: CachedAccessEntry = {
        allowed: false,
        revoked: false,
        expiresAt: now() + ACCESS_CACHE_TTL_MS,
      };
      if (!deps.skipCache) {
        accessCache.set(cacheKey, entry);
      }
      return { allowed: false, revoked: false, unavailable: false };
    }
    const entry: CachedAccessEntry = {
      allowed: true,
      revoked: false,
      expiresAt: now() + ACCESS_CACHE_TTL_MS,
    };
    if (!deps.skipCache) {
      accessCache.set(cacheKey, entry);
    }
    return { allowed: true, revoked: false, unavailable: false };
  } catch (error) {
    const revoked = error instanceof ServiceError && error.statusCode === 401;
    const unavailable = isTransientGitHubError(error);
    const entry: CachedAccessEntry = {
      allowed: false,
      revoked,
      expiresAt: now() + ACCESS_CACHE_TTL_MS,
    };
    if (!deps.skipCache && !unavailable) {
      accessCache.set(cacheKey, entry);
    }
    return { allowed: false, revoked, unavailable };
  }
}

export async function filterReadableRepositoriesForUser<
  T extends RepositoryAccessSubject,
>(
  actorUserId: string,
  repositories: readonly T[],
  deps: RepositoryAccessDeps = {},
): Promise<FilterReadableResult<T>> {
  if (!repositories.length) {
    return { repositories: [], githubAccessRevoked: false, githubUnavailable: false, cacheComplete: true };
  }

  const now = deps.now ?? Date.now;
  const cacheComplete = !deps.cacheOnly || repositories.every((repository) => {
    const entry = accessCache.get(accessCacheKey(actorUserId, repository));
    return Boolean(entry && entry.expiresAt > now());
  });

  const checks = await Promise.all(
    repositories.map(async (repo) => ({
      repo,
      result: await canUserReadRepository(actorUserId, repo, deps),
    })),
  );

  let githubAccessRevoked = false;
  let githubUnavailable = false;
  const readable: T[] = [];
  for (const item of checks) {
    if (item.result.revoked) {
      githubAccessRevoked = true;
    }
    if (item.result.unavailable) {
      githubUnavailable = true;
    }
    if (item.result.allowed) {
      readable.push(item.repo);
    }
  }

  return { repositories: readable, githubAccessRevoked, githubUnavailable, cacheComplete };
}
