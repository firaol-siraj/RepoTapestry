import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatTruncationNotice,
  parseIndexEndpointResponse,
} from "../src/lib/repositories/async-index-response";

describe("parseIndexEndpointResponse", () => {
  const sampleJob = {
    id: "job_1",
    workspaceId: "ws_1",
    repositoryId: "repo_1",
    kind: "MANUAL" as const,
    status: "PENDING" as const,
    phase: "QUEUED" as const,
    requestedRef: null,
    totalFiles: null,
    processedFiles: 0,
    skippedFilesCount: 0,
    truncated: false,
    commitSha: null,
    attemptCount: 0,
    lastError: null,
    cancelRequestedAt: null,
    startedAt: null,
    completedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
  };

  it("parses HTTP 202 async job response", () => {
    const result = parseIndexEndpointResponse(true, { job: sampleJob, deduplicated: false });
    assert.equal(result.kind, "job");
    if (result.kind === "job") {
      assert.equal(result.job.id, "job_1");
      assert.equal(result.deduplicated, false);
    }
  });

  it("parses deduplicated HTTP 202 response without error", () => {
    const result = parseIndexEndpointResponse(true, { job: sampleJob, deduplicated: true });
    assert.equal(result.kind, "job");
    if (result.kind === "job") {
      assert.equal(result.job.id, "job_1");
      assert.equal(result.deduplicated, true);
    }
  });

  it("extracts API error messages for failed requests", () => {
    const result = parseIndexEndpointResponse(
      false,
      { error: { code: "FORBIDDEN", message: "Only public GitHub repositories can be indexed." } },
      "Unable to index this repository.",
    );
    assert.deepEqual(result, {
      kind: "error",
      message: "Only public GitHub repositories can be indexed.",
    });
  });

  it("formats truncation notices for max_files_reached and max_total_bytes_reached", () => {
    assert.equal(formatTruncationNotice(false, null), null);
    assert.match(
      formatTruncationNotice(true, "max_files_reached") ?? "",
      /Maximum file count reached/,
    );
    assert.match(
      formatTruncationNotice(true, "max_total_bytes_reached") ?? "",
      /Repository size limit reached/,
    );
    assert.match(
      formatTruncationNotice(true, null) ?? "",
      /truncated due to configured ingestion limits/,
    );
  });
});
