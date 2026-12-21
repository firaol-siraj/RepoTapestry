import "server-only";
import {
  defaultGitHubClient,
  type GitHubClient,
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
  readonly cacheComplete: boolean;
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
): Promise<{ allowed: boolean; revoked: boolean }> {
  const now = deps.now ?? Date.now;
  const cacheKey = `${actorUserId}:${repository.fullName.toLowerCase()}`;

  if (!deps.skipCache) {
    const cached = accessCache.get(cacheKey);
    if (cached && cached.expiresAt > now()) {
      return { allowed: cached.allowed, revoked: cached.revoked };
    }
    if (deps.cacheOnly) {
      return { allowed: false, revoked: false };
    }
  }

  const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
  const githubClient = deps.githubClient ?? defaultGitHubClient;

  let accessToken: string;
  try {
    accessToken = await getAccessToken(actorUserId);
  } catch (error) {
    const isRevokedOrMissing =
      error instanceof ServiceError &&
      (error.statusCode === 400 || error.statusCode === 401);
    const entry: CachedAccessEntry = {
      allowed: false,
      revoked: isRevokedOrMissing,
      expiresAt: now() + ACCESS_CACHE_TTL_MS,
    };
    if (!deps.skipCache) {
      accessCache.set(cacheKey, entry);
    }
    return { allowed: false, revoked: isRevokedOrMissing };
  }

  try {
    if (repository.externalId) {
      await githubClient.getRepositoryById(accessToken, repository.externalId);
    } else {
      await githubClient.getRepositoryByFullName(
        accessToken,
        repository.owner,
        repository.name,
      );
    }
    const entry: CachedAccessEntry = {
      allowed: true,
      revoked: false,
      expiresAt: now() + ACCESS_CACHE_TTL_MS,
    };
    if (!deps.skipCache) {
      accessCache.set(cacheKey, entry);
    }
    return { allowed: true, revoked: false };
  } catch (error) {
    const revoked = error instanceof ServiceError && error.statusCode === 401;
    const entry: CachedAccessEntry = {
      allowed: false,
      revoked,
      expiresAt: now() + ACCESS_CACHE_TTL_MS,
    };
    if (!deps.skipCache) {
      accessCache.set(cacheKey, entry);
    }
    return { allowed: false, revoked };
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
    return { repositories: [], githubAccessRevoked: false, cacheComplete: true };
  }

  const now = deps.now ?? Date.now;
  const cacheComplete = !deps.cacheOnly || repositories.every((repository) => {
    const entry = accessCache.get(`${actorUserId}:${repository.fullName.toLowerCase()}`);
    return Boolean(entry && entry.expiresAt > now());
  });

  const checks = await Promise.all(
    repositories.map(async (repo) => ({
      repo,
      result: await canUserReadRepository(actorUserId, repo, deps),
    })),
  );

  let githubAccessRevoked = false;
  const readable: T[] = [];
  for (const item of checks) {
    if (item.result.revoked) {
      githubAccessRevoked = true;
    }
    if (item.result.allowed) {
      readable.push(item.repo);
    }
  }

  return { repositories: readable, githubAccessRevoked, cacheComplete };
}
