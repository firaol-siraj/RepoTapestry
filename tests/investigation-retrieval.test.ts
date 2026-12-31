import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  investigationTerms,
  isContextualFollowUp,
  buildInvestigationQuery,
  normalizeInvestigationTerm,
  rankSourceWindows,
  scoreInvestigationExcerpt,
  selectSourceWindows,
} from "../src/lib/investigations/retrieval";
import { matchesRetrievedRelationship } from "../src/lib/services/investigation-retrieval-service";
import { modelInvestigationOutputSchema, verifyModelOutput } from "../src/lib/services/investigation-pipeline-service";

describe("investigation source selection", () => {
  it("does not reward an unrelated import as dependency evidence", () => {
    const query = buildInvestigationQuery("Which library formats dates?");
    const result = scoreInvestigationExcerpt({ filePath: "src/theme.ts", lines: ['import { color } from "palette";'],
      terms: query.terms, query });
    assert.equal(result.score, 0);
    assert.ok(!result.reasons.includes("import syntax"));
  });

  it("normalizes common inflections without collapsing distinct words", () => {
    for (const forms of [
      ["process", "processes", "processed", "processing"],
      ["save", "saves", "saved", "saving"],
      ["create", "created", "creating"],
      ["format", "formats", "formatted", "formatting"],
      ["index", "indexes", "indexed", "indexing"],
      ["status", "statuses"],
      ["class", "classes"],
      ["code", "coded", "coding"],
      ["use", "used", "uses", "using"],
    ]) {
      assert.equal(new Set(forms.map(normalizeInvestigationTerm)).size, 1, forms.join(" / "));
    }
    assert.notEqual(normalizeInvestigationTerm("process"), normalizeInvestigationTerm("processor"));
    assert.notEqual(normalizeInvestigationTerm("string"), normalizeInvestigationTerm("str"));
    assert.notEqual(normalizeInvestigationTerm("status"), normalizeInvestigationTerm("stat"));
    assert.notEqual(normalizeInvestigationTerm("rate"), normalizeInvestigationTerm("rat"));
    assert.notEqual(normalizeInvestigationTerm("code"), normalizeInvestigationTerm("cod"));
  });

  it("matches processing questions to process implementations", () => {
    const query = buildInvestigationQuery("How does processing work?");
    const { windows } = rankSourceWindows([{ filePath: "src/worker.ts", commitSha: "abc",
      content: "export function process() { return 1; }" }], query.terms, [], [], query);
    assert.equal(windows[0]?.filePath, "src/worker.ts");
  });

  it("prefers implementation evidence for ordinary questions and tests for testing questions", () => {
    const files = [
      { filePath: "src/invoice-processing.test.ts", commitSha: "abc", content: 'test("invoice processing", () => processInvoice());' },
      { filePath: "src/invoice-worker.ts", commitSha: "abc", content: "export function processInvoice() { return saveInvoice(); }" },
    ];
    const implementation = buildInvestigationQuery("How does invoice processing work?");
    const ordinary = rankSourceWindows(files, implementation.terms, [], [], implementation).windows;
    assert.equal(ordinary[0]?.filePath, "src/invoice-worker.ts");
    assert.ok(ordinary.some((w) => w.filePath.endsWith(".test.ts")));
    const testing = buildInvestigationQuery("Which tests cover invoice processing?");
    const tests = rankSourceWindows(files, testing.terms, [], [], testing).windows;
    assert.equal(tests[0]?.filePath, "src/invoice-processing.test.ts");
    assert.ok(tests[0]?.ranking?.reasons.includes("testing question"));
  });

  it("extracts identifiers and recognizes contextual follow-ups", () => {
    assert.deepEqual(investigationTerms("Where does createInvoice persist invoices?"),
      ["create", "invoice", "persist", "invoices"]);
    assert.equal(isContextualFollowUp("Can you explain that more simply?"), true);
    assert.equal(isContextualFollowUp("Where are reports generated?"), false);
  });

  it("prioritizes symbol locations and preserves original line numbers in large files", () => {
    const lines = Array.from({ length: 500 }, (_, index) => `const value${index} = 0;`);
    lines[349] = "export function createInvoice() { return saveInvoice(); }";
    const windows = selectSourceWindows([
      { filePath: "src/noise.ts", commitSha: "abc", content: "create invoice" },
      { filePath: "src/invoice.ts", commitSha: "abc", content: lines.join("\n") },
    ], ["create", "invoice"], [
      { filePath: "src/invoice.ts", name: "createInvoice", startLine: 350, endLine: 350 },
    ], []);
    assert.equal(windows[0]?.filePath, "src/invoice.ts");
    assert.equal(windows[0]?.startLine, 346);
    assert.equal(windows[0]?.lines[4], lines[349]);
    assert.equal(windows[0]?.commitSha, "abc");
  });

  it("uses prior paths for a follow-up without matching keywords", () => {
    const windows = selectSourceWindows([
      { filePath: "src/invoice.ts", commitSha: "abc", content: "first\nsecond" },
    ], [], [], ["src/invoice.ts"]);
    assert.equal(windows[0]?.startLine, 1);
    assert.deepEqual(windows[0]?.lines, ["first", "second"]);
  });

  it("checks relationship direction and source location", () => {
    const edges = [{ source: "a", target: "b", type: "CALLS", filePath: "src/a.ts", line: 8 }];
    assert.equal(matchesRetrievedRelationship(edges[0]!, "src/a.ts", 7, 9, edges), true);
    assert.equal(matchesRetrievedRelationship({ source: "b", target: "a", type: "CALLS" }, "src/a.ts", 7, 9, edges), false);
    assert.equal(matchesRetrievedRelationship(edges[0]!, "src/a.ts", 1, 3, edges), false);
  });

  it("rejects lines outside retrieved windows and labels unsupported relationships", () => {
    const output = modelInvestigationOutputSchema.parse({
      shortAnswer: [{ text: "The invoice handler calls the writer.", citationIndex: 1 }],
      steps: [],
      citations: [
        { index: 1, filePath: "src/a.ts", startLine: 3, endLine: 3, quote: "saveInvoice()" },
        { index: 2, filePath: "src/a.ts", startLine: 1, endLine: 1, quote: "first" },
      ],
    });
    const result = verifyModelOutput(output, new Map([["src/a.ts", {
      commitSha: "abc", lines: ["first", "", "saveInvoice()"], ranges: [{ start: 3, end: 3 }],
    }]]), ["invoice"]);
    assert.deepEqual(result.verifiedCitations.map((item) => item.index), [1]);
    assert.equal(result.shortAnswer.length, 0);
    assert.ok(result.markers.some((marker) => marker.kind === "not_found"));
    assert.ok(result.droppedClaims.some((claim) => claim.includes("not retrieved")));
  });
});
