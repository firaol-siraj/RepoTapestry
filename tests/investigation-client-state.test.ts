import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  acceptInvestigationUpdate,
  buildPendingInvestigationReport,
  isInvestigationRunning,
  resolveReportSelection,
  shouldSyncInvestigationUrl,
  upsertInvestigationHistory,
} from "../src/lib/investigations/client-state";
import type { InvestigationReportView } from "../src/lib/investigations/types";

function makeReport(overrides: Partial<InvestigationReportView> & { id: string; question: string }): InvestigationReportView {
  return {
    workspaceId: "ws_1",
    repositoryId: "repo_1",
    repo: "firaol/devshelf",
    branch: "main",
    commit: "a994232",
    scope: null,
    parentId: null,
    status: "ANSWERED",
    stage: "complete",
    retrievedFileCount: 1,
    retrievedLineCount: 10,
    modelProvider: "ollama",
    modelName: "qwen2.5-coder:3b",
    errorMessage: null,
    evidenceChanged: false,
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt: "2026-12-29T10:00:05.000Z",
    shortAnswer: [{ text: "Verified answer.", basis: "SOURCE", citationIndex: 1 }],
    steps: [{
      id: `step_${overrides.id}`,
      phase: "Answer",
      order: 1,
      heading: "Step",
      description: "Details",
      citationIndices: [1],
      resolved: true,
    }],
    markers: [],
    citations: [{
      index: 1,
      filePath: "src/config.ts",
      startLine: 1,
      endLine: 3,
      commitSha: "a994232",
      symbol: "config",
      snippet: "export const config = {};",
      verificationStatus: "RESOLVED",
      contentHash: "hash",
    }],
    suggestedFollowUps: [],
    searchesRun: [],
    ...overrides,
  };
}

describe("investigation client lifecycle state", () => {
  it("replaces investigation A with newly created investigation B and updates history", () => {
    const reportA = makeReport({
      id: "inv_a",
      question: "Where is application configuration loaded",
      shortAnswer: [],
      citations: [],
      steps: [],
      markers: [{ id: "m1", kind: "not_found", title: "Insufficient verified evidence", body: "Old", searches: [] }],
    });
    const historyA = upsertInvestigationHistory([], reportA);

    const pendingB = buildPendingInvestigationReport({
      id: "inv_b",
      workspaceId: "ws_1",
      repo: "firaol/devshelf",
      question: "How is authentication configured?",
    });

    assert.equal(pendingB.id, "inv_b");
    assert.equal(pendingB.question, "How is authentication configured?");
    assert.equal(isInvestigationRunning(pendingB.status), true);
    assert.deepEqual(pendingB.shortAnswer, []);
    assert.deepEqual(pendingB.markers, []);
    assert.deepEqual(pendingB.citations, []);

    const historyB = upsertInvestigationHistory(historyA, pendingB);
    assert.deepEqual(historyB.map((item) => item.id), ["inv_b", "inv_a"]);
  });

  it("rejects delayed updates from investigation A after switching to investigation B", () => {
    const delayedA = makeReport({
      id: "inv_a",
      question: "Where is application configuration loaded",
      status: "ANSWERED",
    });
    const completedB = makeReport({
      id: "inv_b",
      question: "How is authentication configured?",
      status: "ANSWERED",
      citations: [{
        index: 2,
        filePath: "src/auth.ts",
        startLine: 10,
        endLine: 15,
        commitSha: "a994232",
        symbol: "auth",
        snippet: "export const auth = NextAuth({});",
        verificationStatus: "RESOLVED",
        contentHash: "hash_b",
      }],
    });

    assert.equal(acceptInvestigationUpdate("inv_b", delayedA), null);
    assert.equal(acceptInvestigationUpdate("inv_b", completedB)?.id, "inv_b");
    assert.equal(isInvestigationRunning(completedB.status), false);
  });

  it("syncs URL only for the active investigation route and resets citations/steps per report", () => {
    assert.equal(shouldSyncInvestigationUrl("/dashboard/investigations/inv_b", "inv_b"), true);
    assert.equal(shouldSyncInvestigationUrl("/dashboard/investigations/inv_a", "inv_b"), false);
    assert.equal(shouldSyncInvestigationUrl("/dashboard/investigations/inv_b", "inv_a"), false);
    assert.equal(shouldSyncInvestigationUrl("/dashboard/investigations", "inv_a"), false);

    const reportA = makeReport({ id: "inv_a", question: "Question A" });
    const reportB = makeReport({
      id: "inv_b",
      question: "Question B",
      citations: [{
        index: 4,
        filePath: "src/b.ts",
        startLine: 1,
        endLine: 2,
        commitSha: "a994232",
        symbol: "b",
        snippet: "export const b = 1;",
        verificationStatus: "RESOLVED",
        contentHash: "hash_b",
      }],
      steps: [{
        id: "step_b",
        phase: "Answer",
        order: 1,
        heading: "B",
        description: "B",
        citationIndices: [4],
        resolved: true,
      }],
    });

    // Switching from A (cite=1, step=step_inv_a) to B resets to B's citation and step.
    assert.deepEqual(resolveReportSelection(reportB, 1, "step_inv_a"), {
      activeCiteIndex: 4,
      activeStepId: "step_b",
    });

    // Switching back to A selects A's citation and step.
    assert.deepEqual(resolveReportSelection(reportA, 4, "step_b"), {
      activeCiteIndex: 1,
      activeStepId: "step_inv_a",
    });
  });
});
