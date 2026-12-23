import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getGitHubBranchHead } from "../src/lib/integrations/github-head";

describe("GitHub conditional branch-head checks", () => {
  it("sends the stored ETag and reuses it for a 304 response", async () => {
    const request: { url?: URL; headers?: Headers } = {};
    const fetchImpl: typeof fetch = async (input, init) => {
      request.url = new URL(String(input));
      request.headers = new Headers(init?.headers);
      return new Response(null, { status: 304 });
    };

    const result = await getGitHubBranchHead(
      "oauth-token",
      "acme",
      "checkout-platform",
      "main",
      '"head-v1"',
      fetchImpl,
    );

    assert.equal(request.url?.pathname, "/repos/acme/checkout-platform/commits");
    assert.equal(request.url?.searchParams.get("sha"), "main");
    assert.equal(request.url?.searchParams.get("per_page"), "1");
    assert.equal(request.headers?.get("If-None-Match"), '"head-v1"');
    assert.deepEqual(result, { notModified: true, etag: '"head-v1"', sha: null });
  });

  it("returns the latest valid SHA and response ETag", async () => {
    const fetchImpl: typeof fetch = async () => new Response(
      JSON.stringify([{ sha: "a4f9c21" }]),
      { status: 200, headers: { etag: '"head-v2"', "content-type": "application/json" } },
    );

    const result = await getGitHubBranchHead("oauth-token", "acme", "checkout-platform", "main", null, fetchImpl);
    assert.deepEqual(result, { notModified: false, etag: '"head-v2"', sha: "a4f9c21" });
  });
});
