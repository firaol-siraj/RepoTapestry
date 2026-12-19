import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveEffectiveIndexingSettings } from "../src/lib/indexing/file-exclusions";
import { isSafeToPruneRevision, protectedCommitShas, shouldRetryInterruptedIndexJob } from "../src/lib/services/indexing-maintenance-service";

describe("indexing settings precedence", () => {
  it("uses workspace defaults unless a repository override is non-null", () => {
    const workspace = { skipBuiltIns: true, exclusionPatterns: "*.generated.ts", autoIndexOnNewCommit: true };
    assert.deepEqual(resolveEffectiveIndexingSettings(workspace, {}), workspace);
    assert.deepEqual(resolveEffectiveIndexingSettings(workspace, {
      autoIndexOverride: false,
      exclusionPatternsOverride: "keep/**",
    }), {
      skipBuiltIns: true,
      exclusionPatterns: "keep/**",
      autoIndexOnNewCommit: false,
    });
    assert.deepEqual(resolveEffectiveIndexingSettings(workspace, { exclusionPatternsOverride: "" }).exclusionPatterns, "");
  });
});

describe("history retention safety", () => {
  const now = new Date("2026-12-18T00:00:00.000Z");
  const cutoff = new Date("2026-09-19T00:00:00.000Z");
  const oldRevision = { id: "rev-old", commitSha: "old-sha", committedAt: new Date("2026-08-01T00:00:00.000Z"), createdAt: now, hasInvestigations: false, hasEvidence: false };

  it("can prune an old, uncited non-HEAD revision", () => {
    assert.equal(isSafeToPruneRevision(oldRevision, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set() }), true);
  });

  it("preserves HEAD, cited revisions, evidence-linked revisions and saved commit references", () => {
    assert.equal(isSafeToPruneRevision(oldRevision, { cutoff, currentRevisionId: "rev-old", savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision({ ...oldRevision, hasInvestigations: true }, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision({ ...oldRevision, hasEvidence: true }, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision(oldRevision, { cutoff, currentRevisionId: "rev-head", savedCommitShas: new Set(["old-sha"]) }), false);
  });

  it("protects the current HEAD commit from commit-history cleanup", () => {
    assert.deepEqual(protectedCommitShas(["cited-sha"], "head-sha"), new Set(["cited-sha", "head-sha"]));
    assert.deepEqual(protectedCommitShas([], null), new Set());
  });

  it("does not prune revisions inside the configured retention window", () => {
    assert.equal(isSafeToPruneRevision({ ...oldRevision, committedAt: new Date("2026-11-01T00:00:00.000Z") }, { cutoff, currentRevisionId: null, savedCommitShas: new Set() }), false);
    assert.equal(isSafeToPruneRevision({ ...oldRevision, committedAt: null, createdAt: new Date("2026-11-01T00:00:00.000Z") }, { cutoff, currentRevisionId: null, savedCommitShas: new Set() }), false);
  });
});

describe("durable index-job recovery", () => {
  it("retries interrupted work up to three attempts, then stops", () => {
    assert.equal(shouldRetryInterruptedIndexJob(1), true);
    assert.equal(shouldRetryInterruptedIndexJob(2), true);
    assert.equal(shouldRetryInterruptedIndexJob(3), false);
  });
});
