import "server-only";
import { fetchGitHubWithRateLimitBackoff, githubRateLimitError, isGitHubRateLimitResponse } from "@/lib/integrations/github-rate-limit";
import { ServiceError } from "@/lib/services/errors";

export type GitHubBranchHeadResult =
  | { readonly notModified: true; readonly etag: string | null; readonly sha: null }
  | { readonly notModified: false; readonly etag: string | null; readonly sha: string };

/** Conditional branch-head lookup. The ETag is stored per repository; no source patch is requested. */
export async function getGitHubBranchHead(
  accessToken: string,
  owner: string,
  repository: string,
  branch: string,
  etag: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubBranchHeadResult> {
  if (!accessToken.trim()) throw new ServiceError("UNAUTHORIZED", 401, "A GitHub OAuth account must be connected to check this repository.");
  const url = new URL(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/commits`);
  url.searchParams.set("sha", branch);
  url.searchParams.set("per_page", "1");
  const headers = new Headers({
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${accessToken}`,
    "User-Agent": "RepoTapestry",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  if (etag) headers.set("If-None-Match", etag);
  const response = await fetchGitHubWithRateLimitBackoff(fetchImpl, url, { method: "GET", headers, cache: "no-store" });
  if (response.status === 304) return { notModified: true, etag: response.headers.get("etag") ?? etag, sha: null };
  if (!response.ok) {
    if (isGitHubRateLimitResponse(response)) throw githubRateLimitError(response);
    if (response.status === 401) throw new ServiceError("UNAUTHORIZED", 401, "GitHub authorization expired or was revoked.");
    if (response.status === 403) throw new ServiceError("FORBIDDEN", 403, "GitHub denied access to this repository.");
    if (response.status === 404) throw new ServiceError("NOT_FOUND", 404, "The repository or tracked branch is not accessible.");
    throw new ServiceError("BAD_GATEWAY", 502, "GitHub branch check failed.");
  }
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned an invalid branch response."); }
  const first = Array.isArray(payload) ? payload[0] : null;
  const sha = first && typeof first === "object" && "sha" in first && typeof first.sha === "string" ? first.sha : null;
  if (!sha || !/^[a-f0-9]{7,64}$/i.test(sha)) throw new ServiceError("BAD_GATEWAY", 502, "GitHub returned no valid commit for the tracked branch.");
  return { notModified: false, etag: response.headers.get("etag"), sha };
}
