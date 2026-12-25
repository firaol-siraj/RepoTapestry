import "server-only";
import type { RepositoryVisibility } from "@/generated/prisma/enums";
import { ServiceError } from "@/lib/services/errors";
import { fetchGitHubWithRateLimitBackoff, githubRateLimitError, isGitHubRateLimitResponse } from "@/lib/integrations/github-rate-limit";

const GITHUB_API_BASE_URL = "https://api.github.com";

function getGitHubApiBaseUrl(): string {
  const override = process.env.GITHUB_API_BASE_URL?.trim();
  if (!override) return GITHUB_API_BASE_URL;
  try {
    const parsed = new URL(override);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return parsed.origin;
    }
  } catch {
    return GITHUB_API_BASE_URL;
  }
  return GITHUB_API_BASE_URL;
}

export interface NormalizedGitHubRepository {
  readonly externalId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly visibility: RepositoryVisibility;
  readonly defaultBranch: string;
  readonly url: string;
}

export interface GitHubRepositoryPage {
  readonly repositories: readonly NormalizedGitHubRepository[];
  readonly page: number;
  readonly perPage: number;
  readonly hasNextPage: boolean;
  readonly nextPage: number | null;
}

export interface GitHubAuthenticatedUser {
  readonly id: string;
  readonly login: string;
}

export interface ListGitHubRepositoriesOptions {
  readonly page: number;
  readonly perPage: number;
  readonly fetchImpl?: typeof fetch;
}

export interface GitHubClient {
  listAccessibleRepositories(
    accessToken: string,
    options: ListGitHubRepositoriesOptions,
  ): Promise<GitHubRepositoryPage>;
  getRepositoryByFullName(
    accessToken: string | null,
    owner: string,
    name: string,
    fetchImpl?: typeof fetch,
  ): Promise<NormalizedGitHubRepository>;
  getRepositoryById(
    accessToken: string | null,
    externalId: string,
    fetchImpl?: typeof fetch,
  ): Promise<NormalizedGitHubRepository>;
}

interface RawGitHubRepository {
  id?: unknown;
  name?: unknown;
  full_name?: unknown;
  description?: unknown;
  private?: unknown;
  visibility?: unknown;
  default_branch?: unknown;
  html_url?: unknown;
  owner?: {
    login?: unknown;
  } | null;
}

function normalizeVisibility(raw: RawGitHubRepository): RepositoryVisibility {
  if (typeof raw.visibility === "string") {
    const upper = raw.visibility.toUpperCase();
    if (upper === "PUBLIC" || upper === "PRIVATE" || upper === "INTERNAL") {
      return upper;
    }
  }

  return raw.private === true ? "PRIVATE" : "PUBLIC";
}

export function normalizeGitHubRepository(
  raw: unknown,
): NormalizedGitHubRepository {
  if (!raw || typeof raw !== "object") {
    throw new ServiceError(
      "BAD_GATEWAY",
      502,
      "Received an invalid repository payload from GitHub.",
    );
  }

  const record = raw as RawGitHubRepository;
  const idValid =
    typeof record.id === "number" || typeof record.id === "string";
  const ownerLogin = record.owner?.login;

  if (
    !idValid ||
    typeof record.name !== "string" ||
    !record.name.trim() ||
    typeof ownerLogin !== "string" ||
    !ownerLogin.trim() ||
    typeof record.full_name !== "string" ||
    !record.full_name.trim() ||
    typeof record.html_url !== "string" ||
    !record.html_url.trim()
  ) {
    throw new ServiceError(
      "BAD_GATEWAY",
      502,
      "Received an incomplete repository payload from GitHub.",
    );
  }

  const defaultBranch =
    typeof record.default_branch === "string" && record.default_branch.trim()
      ? record.default_branch.trim()
      : "main";

  return {
    externalId: String(record.id),
    owner: ownerLogin.trim(),
    name: record.name.trim(),
    fullName: record.full_name.trim(),
    description:
      typeof record.description === "string" ? record.description : null,
    visibility: normalizeVisibility(record),
    defaultBranch,
    url: record.html_url.trim(),
  };
}

function hasNextPageLink(linkHeader: string | null): boolean {
  if (!linkHeader) {
    return false;
  }

  return /<[^>]+>;\s*rel="next"/i.test(linkHeader);
}

function mapGitHubHttpError(response: Response): ServiceError {
  if (response.status === 401) {
    return new ServiceError(
      "UNAUTHORIZED",
      401,
      "Your GitHub authorization has expired or been revoked. Please reconnect GitHub.",
    );
  }

  if (isGitHubRateLimitResponse(response)) return githubRateLimitError(response);

  if (response.status === 403) {
    return new ServiceError(
      "FORBIDDEN",
      403,
      "GitHub denied access to the requested resource. Check your GitHub permissions.",
    );
  }

  if (response.status === 404) {
    return new ServiceError(
      "NOT_FOUND",
      404,
      "The GitHub repository was not found or is no longer accessible.",
    );
  }

  return new ServiceError(
    "BAD_GATEWAY",
    502,
    "GitHub API request failed. Please try again later.",
  );
}

async function requestGitHubJson(
  path: string,
  accessToken: string | null,
  fetchImpl: typeof fetch = fetch,
  options: { readonly allowUnauthenticated?: boolean } = {},
): Promise<{ data: unknown; headers: Headers }> {
  if (accessToken === null) {
    if (!options.allowUnauthenticated) {
      throw new ServiceError(
        "UNAUTHORIZED",
        401,
        "Your GitHub authorization is missing or expired. Please reconnect GitHub.",
      );
    }
  } else if (!accessToken.trim()) {
    throw new ServiceError(
      "UNAUTHORIZED",
      401,
      "Your GitHub authorization is missing or expired. Please reconnect GitHub.",
    );
  }

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "RepoTapestry",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (accessToken !== null) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  let response: Response;
  try {
    response = await fetchGitHubWithRateLimitBackoff(fetchImpl, `${getGitHubApiBaseUrl()}${path}`, {
      method: "GET",
      headers,
      cache: "no-store",
    });
  } catch {
    throw new ServiceError(
      "BAD_GATEWAY",
      502,
      "Failed to reach GitHub API. Please try again later.",
    );
  }

  if (!response.ok) {
    throw mapGitHubHttpError(response);
  }

  try {
    const data: unknown = await response.json();
    return { data, headers: response.headers };
  } catch {
    throw new ServiceError(
      "BAD_GATEWAY",
      502,
      "Received an invalid JSON response from GitHub.",
    );
  }
}

export async function listAccessibleGitHubRepositories(
  accessToken: string,
  options: ListGitHubRepositoriesOptions,
): Promise<GitHubRepositoryPage> {
  const params = new URLSearchParams({
    affiliation: "owner,collaborator,organization_member",
    sort: "updated",
    direction: "desc",
    page: String(options.page),
    per_page: String(options.perPage),
  });

  const { data, headers } = await requestGitHubJson(
    `/user/repos?${params.toString()}`,
    accessToken,
    options.fetchImpl,
  );

  if (!Array.isArray(data)) {
    throw new ServiceError(
      "BAD_GATEWAY",
      502,
      "Expected a list of repositories from GitHub.",
    );
  }

  const repositories = data.map((item) => normalizeGitHubRepository(item));
  const hasNextPage = hasNextPageLink(headers.get("link"));

  return {
    repositories,
    page: options.page,
    perPage: options.perPage,
    hasNextPage,
    nextPage: hasNextPage ? options.page + 1 : null,
  };
}

export async function getGitHubRepositoryByFullName(
  accessToken: string | null,
  owner: string,
  name: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NormalizedGitHubRepository> {
  const encodedOwner = encodeURIComponent(owner);
  const encodedName = encodeURIComponent(name);
  const { data } = await requestGitHubJson(
    `/repos/${encodedOwner}/${encodedName}`,
    accessToken,
    fetchImpl,
    { allowUnauthenticated: true },
  );

  return normalizeGitHubRepository(data);
}

export async function getGitHubRepositoryById(
  accessToken: string | null,
  externalId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NormalizedGitHubRepository> {
  if (!/^\d+$/.test(externalId)) {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "Invalid GitHub repository external ID.",
    );
  }

  const { data } = await requestGitHubJson(
    `/repositories/${externalId}`,
    accessToken,
    fetchImpl,
    { allowUnauthenticated: true },
  );

  return normalizeGitHubRepository(data);
}

export async function getAuthenticatedGitHubUser(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubAuthenticatedUser> {
  const { data } = await requestGitHubJson("/user", accessToken, fetchImpl);
  if (!data || typeof data !== "object") {
    throw new ServiceError("BAD_GATEWAY", 502, "Received an invalid GitHub account payload.");
  }
  const record = data as { id?: unknown; login?: unknown };
  if ((typeof record.id !== "number" && typeof record.id !== "string") || typeof record.login !== "string" || !record.login.trim()) {
    throw new ServiceError("BAD_GATEWAY", 502, "Received an incomplete GitHub account payload.");
  }
  return { id: String(record.id), login: record.login.trim() };
}

export const defaultGitHubClient: GitHubClient = {
  listAccessibleRepositories: listAccessibleGitHubRepositories,
  getRepositoryByFullName: getGitHubRepositoryByFullName,
  getRepositoryById: getGitHubRepositoryById,
};

export interface GitHubBranchHead {
  readonly commitSha: string;
  readonly committedAt: string | null;
}

const branchHeadCache = new Map<string, { value: GitHubBranchHead | null; expiresAt: number }>();
const BRANCH_HEAD_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Fetches the head commit SHA and timestamp for a GitHub branch, cached for 5 minutes.
 * Returns null if the branch or commit cannot be inspected.
 */
export async function getGitHubBranchHead(
  accessToken: string,
  owner: string,
  name: string,
  branch: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubBranchHead | null> {
  const key = `${owner.toLowerCase()}/${name.toLowerCase()}@${branch}`;
  const cached = branchHeadCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const encodedOwner = encodeURIComponent(owner);
    const encodedName = encodeURIComponent(name);
    const encodedBranch = encodeURIComponent(branch);
    const { data } = await requestGitHubJson(
      `/repos/${encodedOwner}/${encodedName}/branches/${encodedBranch}`,
      accessToken,
      fetchImpl,
    );
    const commitObj = (data as { commit?: { sha?: unknown; commit?: { committer?: { date?: unknown }; author?: { date?: unknown } } } })?.commit;
    const sha = typeof commitObj?.sha === "string" ? commitObj.sha : null;
    if (!sha) {
      branchHeadCache.set(key, { value: null, expiresAt: Date.now() + BRANCH_HEAD_CACHE_TTL_MS });
      return null;
    }
    const rawDate =
      typeof commitObj?.commit?.committer?.date === "string"
        ? commitObj.commit.committer.date
        : typeof commitObj?.commit?.author?.date === "string"
          ? commitObj.commit.author.date
          : null;
    const value: GitHubBranchHead = { commitSha: sha, committedAt: rawDate };
    branchHeadCache.set(key, { value, expiresAt: Date.now() + BRANCH_HEAD_CACHE_TTL_MS });
    return value;
  } catch {
    branchHeadCache.set(key, { value: null, expiresAt: Date.now() + BRANCH_HEAD_CACHE_TTL_MS });
    return null;
  }
}
