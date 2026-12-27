import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCodeSearchResponse } from "../src/lib/search/response";
import { RequestRaceGuard } from "../src/lib/search/request-guard";
import { createPreviewHighlighter } from "../src/lib/search/preview-highlights";

describe("frontend search response", () => {
  it("consumes the direct API response, including file groups and highlight ranges", () => {
    const payload = {
      query: "example", tookMs: 12, totalMatches: 2, totalFiles: 1,
      truncated: false, partial: { repos: [] }, nextCursor: null,
      groups: [{
        repositoryId: "repo", workspaceId: "workspace", repo: "owner/project",
        branch: "main", path: "src/example.ts", language: "TypeScript",
        commit: null, indexedAt: null, stale: null, matchCount: 2,
        matches: [
          { line: 4, isDefinition: true, snippet: "function example()", ranges: [[9, 16]] },
          { line: 9, isDefinition: false, snippet: "example()", ranges: [[0, 7]] },
        ],
      }],
    };
    assert.deepEqual(parseCodeSearchResponse(payload), payload);
    assert.throws(() => parseCodeSearchResponse({ data: payload }), /Invalid search response/);
    assert.throws(() => parseCodeSearchResponse({ ...payload, groups: 1 }), /Invalid search response/);
    assert.throws(() => parseCodeSearchResponse({ ...payload, groups: [{ path: "src" }] }), /Invalid search response/);
  });

  it("accepts a genuine empty response", () => {
    const empty = {
      query: "missing", tookMs: 1, totalMatches: 0, totalFiles: 0,
      partial: { repos: [] }, groups: [], nextCursor: null,
    };
    assert.deepEqual(parseCodeSearchResponse(empty), empty);
  });

  it("accepts requests after effect cleanup and rejects old completions", () => {
    const guard = new RequestRaceGuard();
    const first = guard.begin();
    guard.abortCurrent();
    const replayed = guard.begin();
    assert.equal(first.signal.aborted, true);
    assert.equal(guard.isLatest(first.requestId), false);
    assert.equal(guard.isLatest(replayed.requestId), true);
    guard.abortCurrent();
    assert.equal(guard.isLatest(replayed.requestId), false);
  });

  it("highlights full preview lines using their original offsets", () => {
    const highlight = createPreviewHighlighter("lang:typescript example", false, false);
    assert.deepEqual(highlight("    Example(example)"), [[4, 11], [12, 19]]);
    assert.deepEqual(createPreviewHighlighter("^\\s+example", false, true)("  Example()"), [[0, 9]]);
    assert.deepEqual(createPreviewHighlighter("path:src", false, false)("src/file.ts"), []);
  });
});
