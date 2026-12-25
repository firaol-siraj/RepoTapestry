import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { listGitHubEvolutionCommits } from "../src/lib/integrations/github-evolution-client";
import {
  classifyEvolutionInvestigationImpact,
  classifyEvolutionModule,
  citedRangeMatches,
  compareDependencyManifests,
  compareSourceSymbols,
  relevantDiff,
  summaryGrounded,
} from "../src/lib/services/evolution-analysis-service";
import { selectEvolutionBackfillBatch } from "../src/lib/services/repository-evolution-history-service";
import { requireReadableEvolutionRepository } from "../src/lib/services/repository-evolution-service";
import { ServiceError } from "../src/lib/services/errors";
import type { prisma } from "../src/lib/prisma";

describe("repository evolution analysis", () => {
  it("reports added, removed, and updated manifest dependencies, and marks invalid manifests unavailable", () => {
    const result = compareDependencyManifests([{
      path: "package.json",
      before: JSON.stringify({ dependencies: { keep: "1.0.0", remove: "2.0.0", update: "3.0.0" } }),
      after: JSON.stringify({ dependencies: { keep: "1.0.0", update: "3.1.0", add: "4.0.0" } }),
    }]);
    assert.equal(result.status, "CHECKED");
    assert.deepEqual(new Map(result.changes.map((change) => [change.packageName, change.changeType])), new Map([
      ["add", "ADDED"],
      ["remove", "REMOVED"],
      ["update", "UPDATED"],
    ]));
    assert.equal(compareDependencyManifests([{ path: "package.json", before: "{", after: "{}" }]).status, "UNAVAILABLE");
  });

  it("compares bounded TypeScript exports and top-level symbols", async () => {
    const result = await compareSourceSymbols([
      {
        path: "src/refunds.ts",
        status: "MODIFIED",
        before: "export function keep() { return 1; }\nexport const change = () => 'old';\nexport function removeMe() {}",
        after: "export function keep() { return 1; }\nexport const change = () => 'new';\nexport function addMe() {}",
      },
    ]);
    assert.equal(result.status, "CHECKED");
    assert.deepEqual(new Set(result.changes.map((change) => `${change.name}:${change.changeType}`)), new Set([
      "change:MODIFIED",
      "addMe:ADDED",
      "removeMe:DELETED",
    ]));
  });

  it("selects a citation-overlapping diff hunk and preserves its real line numbers", () => {
    const patch = [
      "@@ -4,2 +4,2 @@ first",
      " context one",
      "-old line",
      "+new line",
      "@@ -28,2 +28,2 @@ second",
      " context two",
      "-old cited line",
      "+new cited line",
    ].join("\n");
    const diff = relevantDiff([{ path: "src/refunds.ts", additions: 2, deletions: 2, patch }], "src/refunds.ts", { startLine: 28, endLine: 29 });
    assert.equal(diff?.lines.some((line) => line.kind === "added" && line.newLine === 29 && line.text === "new cited line"), true);
    assert.equal(diff?.lines.some((line) => line.text === "new line"), false);
  });

  it("accepts only summaries that cite known files and symbols", () => {
    assert.equal(summaryGrounded("Updates `src/refunds.ts` to add `buildRefundEntries`.", ["src/refunds.ts"], ["buildRefundEntries"]), true);
    assert.equal(summaryGrounded("Updates `src/private.ts` to add `buildRefundEntries`.", ["src/refunds.ts"], ["buildRefundEntries"]), false);
    assert.equal(summaryGrounded("Adds `unknownFunction`.", ["src/refunds.ts"], ["buildRefundEntries"]), false);
  });

  it("checks citation text only at its stored source line range", () => {
    const source = "header\ncited lines\nchanged here\ncited lines";
    assert.equal(citedRangeMatches(source, 2, 2, "cited lines"), true);
    assert.equal(citedRangeMatches(source, 3, 3, "cited lines"), false);
    assert.equal(citedRangeMatches(source, 0, 1, "header"), false);
  });

  it("assigns service modules at repository-root services paths", () => {
    assert.deepEqual(classifyEvolutionModule("services/billing-engine/src/refund.ts"), { name: "billing-engine", layer: "Service" });
  });

  it("classifies all three saved-investigation impact statuses from verified inputs", () => {
    const cite = { id: "cite-1", filePath: "src/webhooks/stripe.ts", startLine: 24, endLine: 41 };
    const shared = { investigationId: "investigation-1", title: "Webhook verification", relevantCitations: [cite], citationModules: ["src/webhooks"], changedModules: ["src/webhooks"] };
    assert.equal(classifyEvolutionInvestigationImpact({ ...shared, changedCitation: cite })?.status, "EVIDENCE_CHANGED");
    assert.equal(classifyEvolutionInvestigationImpact(shared)?.status, "MAY_BE_AFFECTED");
    assert.match(classifyEvolutionInvestigationImpact(shared)?.detail ?? "", /historical callers not traced/);
    assert.equal(classifyEvolutionInvestigationImpact({ ...shared, unchangedCitation: cite })?.status, "CITED_CODE_UNCHANGED");
    assert.equal(classifyEvolutionInvestigationImpact({ ...shared, unchangedCitation: cite, moduleOnlyCitation: cite })?.status, "MAY_BE_AFFECTED");
    assert.equal(classifyEvolutionInvestigationImpact({ ...shared, citationModules: [], changedModules: [] })?.status, "CITED_CODE_UNCHANGED");
    assert.equal(classifyEvolutionInvestigationImpact({ ...shared, relevantCitations: [], citationModules: [] }), null);
  });

  it("caps the first backfill at 500 commits across 100-commit pages", () => {
    const page = Array.from({ length: 100 }, (_, index) => ({ sha: `${index}` }));
    assert.deepEqual(selectEvolutionBackfillBatch(page, 1, true), { commits: page, complete: false });
    assert.deepEqual(selectEvolutionBackfillBatch(page, 5, true), { commits: page, complete: true });
    assert.deepEqual(selectEvolutionBackfillBatch(page, 6, true), { commits: [], complete: true });
  });

  it("reads GitHub page cursors and ETags for incremental history requests", async () => {
    let requestedUrl = "";
    let requestedEtag: string | null = null;
    const fetchImpl: typeof fetch = async (input, init) => {
      requestedUrl = String(input);
      requestedEtag = new Headers(init?.headers).get("if-none-match");
      return new Response(JSON.stringify([{
        sha: "0123456789abcdef0123456789abcdef01234567",
        commit: { message: "real commit", author: { name: "A", date: "2026-12-15T12:00:00Z" } },
        parents: [],
      }]), { status: 200, headers: { etag: '"history-v1"', link: '<https://api.github.com/repos/o/r/commits?page=2>; rel="next"' } });
    };
    const page = await listGitHubEvolutionCommits("oauth-token", "o", "r", { branch: "main", page: 1, perPage: 100, etag: '"history-old"', fetchImpl });
    assert.match(requestedUrl, /page=1/);
    assert.equal(requestedEtag, '"history-old"');
    assert.equal(page.hasNextPage, true);
    assert.equal(page.etag, '"history-v1"');
    assert.equal(page.commits[0]?.message, "real commit");
  });

  it("hides repository details when GitHub read access is denied", async () => {
    const accessed: string[] = [];
    const fakeDb = {
      repository: {
        findUnique: async () => {
          accessed.push("repository");
          return {
            id: "repo-1", owner: "private", name: "secret", fullName: "private/secret", externalId: "123",
            defaultBranch: "main", indexingStatus: "READY", contentCommitSha: "abcdef0",
            currentRevision: { commitSha: "abcdef0" }, workspace: { slug: "secret-workspace" },
          };
        },
      },
    } as unknown as typeof prisma;
    await assert.rejects(
      requireReadableEvolutionRepository("user-1", "workspace-1", "repo-1", {
        db: fakeDb,
        requireMembership: async () => ({
          id: "membership-1", workspaceId: "workspace-1", userId: "user-1", role: "MEMBER" as never,
          createdAt: new Date(), updatedAt: new Date(), lastActiveAt: null,
        }),
        canRead: async () => ({ allowed: false, revoked: false, unavailable: false }),
      }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 403 && !error.message.includes("private/secret"),
    );
    assert.deepEqual(accessed, ["repository"]);
  });
});
