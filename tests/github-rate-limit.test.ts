import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fetchGitHubWithRateLimitBackoff,
  githubRateLimitError,
} from "../src/lib/integrations/github-rate-limit";

describe("GitHub rate-limit handling", () => {
  it("honors a short Retry-After window before retrying", async () => {
    let requests = 0;
    const waits: number[] = [];
    const fetchImpl: typeof fetch = async () => {
      requests += 1;
      return requests === 1
        ? new Response(null, { status: 429, headers: { "retry-after": "1" } })
        : new Response("{}", { status: 200 });
    };

    const response = await fetchGitHubWithRateLimitBackoff(fetchImpl, "https://api.github.com/test", {}, {
      sleep: async (milliseconds) => { waits.push(milliseconds); },
      now: () => 1_000,
    });

    assert.equal(response.status, 200);
    assert.equal(requests, 2);
    assert.deepEqual(waits, [1_000]);
  });

  it("surfaces long quota waits with a clear retry time without polling GitHub", async () => {
    let requests = 0;
    const fetchImpl: typeof fetch = async () => {
      requests += 1;
      return new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "75" } });
    };

    const response = await fetchGitHubWithRateLimitBackoff(fetchImpl, "https://api.github.com/test", {}, {
      sleep: async () => assert.fail("long waits must not be retried in the request"),
      now: () => 1_000,
    });

    assert.equal(requests, 1);
    assert.match(githubRateLimitError(response, 1_000).message, /try again in about 2 minutes/i);
  });
});
