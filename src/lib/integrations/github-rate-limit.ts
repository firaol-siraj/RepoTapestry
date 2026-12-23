import { ServiceError } from "@/lib/services/errors";

const MAX_AUTOMATIC_RETRY_MS = 2_000;
const MAX_RATE_LIMIT_RETRIES = 2;

export function isGitHubRateLimitResponse(response: Response): boolean {
  return response.status === 429 || response.headers.has("retry-after") ||
    (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
}

export function githubRetryAfterMs(headers: Headers, now = Date.now()): number {
  const retryAfter = headers.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) return Math.max(0, retryAt - now);
  }

  const reset = Number(headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1_000 - now);
  return 60_000;
}

export function githubRateLimitError(response: Response, now = Date.now()): ServiceError {
  const retryMs = githubRetryAfterMs(response.headers, now);
  const retryIn = retryMs >= 60_000
    ? `${Math.ceil(retryMs / 60_000)} minute${Math.ceil(retryMs / 60_000) === 1 ? "" : "s"}`
    : `${Math.max(1, Math.ceil(retryMs / 1_000))} second${Math.max(1, Math.ceil(retryMs / 1_000)) === 1 ? "" : "s"}`;
  return new ServiceError("RATE_LIMITED", 429, `GitHub is rate-limiting requests. Try again in about ${retryIn}.`);
}

/** Honor short Retry-After/reset windows with bounded backoff; surface longer
 * waits to the caller instead of holding a request open for minutes. */
export async function fetchGitHubWithRateLimitBackoff(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
  options: { sleep?: (milliseconds: number) => Promise<void>; now?: () => number } = {},
): Promise<Response> {
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const now = options.now ?? Date.now;
  let response = await fetchImpl(input, init);
  let attempt = 0;

  while (isGitHubRateLimitResponse(response) && attempt < MAX_RATE_LIMIT_RETRIES) {
    const serverWait = githubRetryAfterMs(response.headers, now());
    if (serverWait > MAX_AUTOMATIC_RETRY_MS) break;
    const backoff = Math.min(250 * 2 ** attempt, MAX_AUTOMATIC_RETRY_MS);
    await sleep(Math.max(serverWait, backoff));
    attempt += 1;
    response = await fetchImpl(input, init);
  }

  return response;
}
