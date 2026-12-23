import "server-only";
import { ServiceError } from "@/lib/services/errors";
import { fetchGitHubWithRateLimitBackoff, githubRateLimitError, isGitHubRateLimitResponse } from "@/lib/integrations/github-rate-limit";

const API_ROOT = "https://api.github.com";
const DEFAULT_HEADERS = {
  Accept: "application/vnd.github+json",
  "User-Agent": "RepoTapestry",
  "X-GitHub-Api-Version": "2022-11-28",
};

export interface GitHubEvolutionCommit {
  readonly sha: string;
  readonly message: string;
  readonly authorName: string | null;
  readonly authorLogin: string | null;
  readonly committedAt: string;
  readonly parentShas: readonly string[];
}

export interface GitHubEvolutionFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: "ADDED" | "MODIFIED" | "DELETED";
  readonly additions: number;
  readonly deletions: number;
  /** Patch content is transient and must never be persisted or logged. */
  readonly patch: string | null;
}

export interface GitHubEvolutionCommitDetail extends GitHubEvolutionCommit {
  readonly additions: number;
  readonly deletions: number;
  readonly files: readonly GitHubEvolutionFile[];
}

export interface GitHubCommitPage {
  readonly commits: readonly GitHubEvolutionCommit[];
  readonly etag: string | null;
  readonly hasNextPage: boolean;
  readonly notModified: boolean;
}

export interface GitHubTag {
  readonly name: string;
  readonly targetSha: string;
}

function apiError(response: Response): ServiceError {
  if (response.status === 401) return new ServiceError("UNAUTHORIZED", 401, "Your GitHub authorization has expired or been revoked. Please reconnect GitHub.");
  if (isGitHubRateLimitResponse(response)) return githubRateLimitError(response);
  if (response.status === 403) return new ServiceError("FORBIDDEN", 403, "GitHub denied access to the requested repository data.");
  if (response.status === 404) return new ServiceError("NOT_FOUND", 404, "The requested GitHub commit or file was not found.");
  return new ServiceError("BAD_GATEWAY", 502, "GitHub API request failed. Please try again later.");
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function safeString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function parseCommit(value: unknown): GitHubEvolutionCommit {
  const row = object(value);
  const commit = object(row?.commit);
  const author = object(commit?.author);
  const gitAuthor = object(commit?.committer);
  const githubAuthor = object(row?.author);
  const parents = Array.isArray(row?.parents) ? row.parents.map((parent) => safeString(object(parent)?.sha)).filter((sha): sha is string => Boolean(sha)) : [];
  const sha = safeString(row?.sha);
  const message = safeString(commit?.message);
  const committedAt = safeString(gitAuthor?.date) ?? safeString(author?.date);
  if (!sha || !message || !committedAt) throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned an incomplete commit record.");
  return {
    sha,
    message,
    authorName: safeString(author?.name),
    authorLogin: safeString(githubAuthor?.login),
    committedAt,
    parentShas: parents,
  };
}

async function request(
  path: string,
  accessToken: string,
  accept = DEFAULT_HEADERS.Accept,
  fetchImpl: typeof fetch = fetch,
  ifNoneMatch?: string | null,
): Promise<{ response: Response; data?: unknown }> {
  if (!accessToken.trim()) throw new ServiceError("UNAUTHORIZED", 401, "A linked GitHub account is required.");
  let response: Response;
  try {
    response = await fetchGitHubWithRateLimitBackoff(fetchImpl, `${API_ROOT}${path}`, {
      method: "GET",
      headers: {
        ...DEFAULT_HEADERS,
        Accept: accept,
        Authorization: `Bearer ${accessToken}`,
        ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}),
      },
      cache: "no-store",
    });
  } catch {
    throw new ServiceError("BAD_GATEWAY", 502, "Failed to reach GitHub API. Please try again later.");
  }
  if (response.status === 304) return { response };
  if (!response.ok) throw apiError(response);
  return { response, data: accept.includes("json") ? await response.json().catch(() => { throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned invalid JSON."); }) : await response.text() };
}

function ownerRepo(owner: string, name: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function hasNextPage(link: string | null): boolean {
  return Boolean(link && /<[^>]+>;\s*rel="next"/i.test(link));
}

export async function listGitHubEvolutionCommits(
  accessToken: string,
  owner: string,
  name: string,
  options: { branch: string; page: number; perPage: number; since?: string | null; etag?: string | null; fetchImpl?: typeof fetch },
): Promise<GitHubCommitPage> {
  const params = new URLSearchParams({ sha: options.branch, page: String(options.page), per_page: String(options.perPage) });
  if (options.since) params.set("since", options.since);
  const { response, data } = await request(`${ownerRepo(owner, name)}/commits?${params}`, accessToken, DEFAULT_HEADERS.Accept, options.fetchImpl, options.etag);
  if (response.status === 304) return { commits: [], etag: response.headers.get("etag") ?? options.etag ?? null, hasNextPage: false, notModified: true };
  if (!Array.isArray(data)) throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned an invalid commit page.");
  return {
    commits: data.map(parseCommit),
    etag: response.headers.get("etag"),
    hasNextPage: hasNextPage(response.headers.get("link")),
    notModified: false,
  };
}

export async function getGitHubEvolutionCommit(
  accessToken: string,
  owner: string,
  name: string,
  sha: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubEvolutionCommitDetail> {
  const safeSha = encodeURIComponent(sha);
  const { data } = await request(`${ownerRepo(owner, name)}/commits/${safeSha}`, accessToken, DEFAULT_HEADERS.Accept, fetchImpl);
  const raw = object(data);
  const commit = parseCommit(data);
  const stats = object(raw?.stats);
  const rawFiles = Array.isArray(raw?.files) ? raw.files : [];
  const files = rawFiles.map((item): GitHubEvolutionFile => {
    const file = object(item);
    const path = safeString(file?.filename);
    if (!path) throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned a commit file without a path.");
    const status = file?.status === "added" ? "ADDED" : file?.status === "removed" ? "DELETED" : "MODIFIED";
    return {
      path,
      previousPath: safeString(file?.previous_filename),
      status,
      additions: typeof file?.additions === "number" ? file.additions : 0,
      deletions: typeof file?.deletions === "number" ? file.deletions : 0,
      patch: safeString(file?.patch),
    };
  });
  return {
    ...commit,
    additions: typeof stats?.additions === "number" ? stats.additions : files.reduce((sum, file) => sum + file.additions, 0),
    deletions: typeof stats?.deletions === "number" ? stats.deletions : files.reduce((sum, file) => sum + file.deletions, 0),
    files,
  };
}

export async function getGitHubFileAtCommit(
  accessToken: string,
  owner: string,
  name: string,
  path: string,
  sha: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const filePath = path.split("/").map(encodeURIComponent).join("/");
  const { data } = await request(`${ownerRepo(owner, name)}/contents/${filePath}?ref=${encodeURIComponent(sha)}`, accessToken, DEFAULT_HEADERS.Accept, fetchImpl);
  const file = object(data);
  if (file?.encoding !== "base64" || typeof file.content !== "string") return null;
  const decoded = Buffer.from(file.content.replaceAll("\n", ""), "base64").toString("utf8");
  if (Buffer.byteLength(decoded, "utf8") > 1_000_000) return null;
  return decoded;
}

export async function listGitHubTags(
  accessToken: string,
  owner: string,
  name: string,
  fetchImpl: typeof fetch = fetch,
): Promise<readonly GitHubTag[]> {
  const { data } = await request(`${ownerRepo(owner, name)}/tags?per_page=100`, accessToken, DEFAULT_HEADERS.Accept, fetchImpl);
  if (!Array.isArray(data)) throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned an invalid tag list.");
  return data.flatMap((entry) => {
    const row = object(entry);
    const commit = object(row?.commit);
    const tagName = safeString(row?.name);
    const targetSha = safeString(commit?.sha);
    return tagName && targetSha ? [{ name: tagName, targetSha }] : [];
  });
}

export async function getGitHubDiff(
  accessToken: string,
  owner: string,
  name: string,
  sha: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const { data } = await request(`${ownerRepo(owner, name)}/commits/${encodeURIComponent(sha)}`, accessToken, "application/vnd.github.diff", fetchImpl);
  return typeof data === "string" ? data : "";
}
