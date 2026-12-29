import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { budgetInvestigationContext, ContextBudgetError, OLLAMA_TEMPLATE_RESERVE } from "../src/lib/investigations/context-budget";
import type { SourceWindow } from "../src/lib/investigations/retrieval";

function windowFor(filePath: string, lines: string[], startLine = 1): SourceWindow {
  return { filePath, lines, startLine, endLine: startLine + lines.length - 1, commitSha: "abc" };
}

const base = {
  system: "Return JSON with exact source claims.", question: "Where is invoice saved?",
  terms: ["invoice", "saved"], contextTokens: 2048, outputTokens: 512, relationships: [],
};

describe("local investigation context budget", () => {
  it("distinguishes budget exclusions from low-relevance exclusions", () => {
    const result = budgetInvestigationContext({ ...base, contextTokens: 4096, windows: [
      windowFor("src/invoice.ts", ["export const invoice = saveInvoice();"]),
      windowFor("src/large.ts", ["invoice " + "x".repeat(4000)]),
      windowFor("src/colors.ts", ["export const blue = true;"]),
    ] });
    assert.equal(result.contextLimitOmittedChunks, 1);
    assert.equal(result.lowRelevanceOmittedChunks, 1);
    assert.equal(result.omittedChunks, 2);
    assert.equal(result.decisions.find((d) => d.filePath === "src/colors.ts")?.decision, "low-relevance");
    assert.equal(result.decisions.find((d) => d.filePath === "src/large.ts")?.decision, "context-limit");
  });

  it("budgets adjacent chunks using their merged serialized header", () => {
    const lines = Array.from({ length: 24 }, (_, i) => `line ${i + 1} ${"x".repeat(12)}`);
    const result = budgetInvestigationContext({ system: "s".repeat(957), question: "How does date formatting work?",
      windows: [{ ...windowFor("src/format.ts", lines), commitSha: "a".repeat(40),
        ranking: { score: 1, reasons: [], anchorLine: 1 } }],
      relationships: [], terms: [], contextTokens: 4096, outputTokens: 1024 });
    assert.equal(result.selectedChunks, 2);
    assert.equal(result.omittedChunks, 0);
    assert.equal(result.windows.length, 1);
    assert.equal(result.windows[0]?.endLine, 24);
    assert.equal(result.estimatedInputTokens, 1731);
    assert.equal(result.inputLimit, 1792);
    assert.equal(result.user.match(/FILE: src\/format\.ts/g)?.length, 1);
    const separate = result.user.replace("\n13: ", `\n\nFILE: src/format.ts (${'a'.repeat(40)})\n13: `);
    assert.equal(957 + Buffer.byteLength(separate), 1795);
  });

  it("still omits adjacent chunks that exceed the limit after merging", () => {
    const lines = Array.from({ length: 24 }, (_, i) => `line ${i + 1} ${"x".repeat(25)}`);
    const result = budgetInvestigationContext({ system: "s".repeat(957), question: "How does date formatting work?",
      windows: [{ ...windowFor("src/format.ts", lines), commitSha: "a".repeat(40),
        ranking: { score: 1, reasons: [], anchorLine: 1 } }],
      relationships: [], terms: [], contextTokens: 4096, outputTokens: 1024 });
    assert.equal(result.selectedChunks, 1);
    assert.equal(result.omittedChunks, 1);
    assert.ok(result.estimatedInputTokens <= result.inputLimit);
  });

  it("keeps separate ranges and revisions separate and in source order", () => {
    const result = budgetInvestigationContext({ ...base, contextTokens: 4096, windows: [
      windowFor("a.ts", ["invoice later"], 30), windowFor("a.ts", ["invoice first"], 1),
      { ...windowFor("a.ts", ["invoice other revision"], 2), commitSha: "other" },
      windowFor("b.ts", ["invoice other file"], 2),
    ] });
    assert.equal(result.windows.length, 4);
    assert.deepEqual(result.windows.filter((w) => w.filePath === "a.ts" && w.commitSha === "abc")
      .map((w) => w.startLine), [1, 30]);
  });

  it("ranks each chunk by its own content instead of the parent score", () => {
    const lines = [
      ...Array(12).fill(`unrelated ${"x".repeat(28)}`),
      ...Array(12).fill(`invoice ${"x".repeat(28)}`),
    ];
    const result = budgetInvestigationContext({ ...base, windows: [{ ...windowFor("src/util.ts", lines),
      ranking: { score: 1000, reasons: ["parent score"], anchorLine: 1 } }] });
    assert.equal(result.windows[0]?.startLine, 13);
    assert.equal(result.decisions.find((d) => d.startLine === 1)?.decision, "context-limit");
    assert.ok(result.decisions.every((d) => d.score < 1000));
  });

  it("selects complementary files before repeating the same evidence", () => {
    const result = budgetInvestigationContext({ ...base, question: "How does invoice ledger work?",
      terms: ["invoice", "ledger"], contextTokens: 4096, windows: [
        windowFor("src/invoice.ts", Array(24).fill("invoice")), windowFor("src/ledger.ts", ["ledger"]),
      ] });
    const selected = result.decisions.filter((d) => d.decision === "selected");
    assert.deepEqual(selected.map((d) => [d.filePath, d.startLine]), [
      ["src/invoice.ts", 1], ["src/ledger.ts", 1], ["src/invoice.ts", 13],
    ]);
    assert.equal(result.windows.find((w) => w.filePath === "src/invoice.ts")?.endLine, 24);
  });

  it("prefers distinct evidence over a duplicate in another file", () => {
    const repeated = "export const invoice = createInvoice();";
    const result = budgetInvestigationContext({ ...base, question: "How do invoice and ledger work?",
      terms: ["invoice", "ledger"], contextTokens: 4096, windows: [
        windowFor("src/a.ts", [repeated]), windowFor("src/b.ts", [repeated]),
        windowFor("src/c.ts", ["export const ledger = createLedger();"]),
      ] });
    assert.deepEqual(result.decisions.filter((d) => d.decision === "selected").map((d) => d.filePath),
      ["src/a.ts", "src/c.ts", "src/b.ts"]);
  });

  it("ranks relevant chunks and preserves original lines and paths within the budget", () => {
    const windows = [
      windowFor("noise.ts", Array(48).fill("unrelated code ".repeat(12))),
      windowFor("invoice.ts", ["function saveInvoice() {", "  saved = true;", "}"], 40),
    ];
    const result = budgetInvestigationContext({ ...base, windows });
    assert.ok(result.omittedChunks > 0);
    assert.ok(result.windows.some((window) => window.filePath === "invoice.ts" && window.startLine === 40));
    assert.match(result.user, /40: function saveInvoice/);
    assert.ok(result.estimatedInputTokens + base.outputTokens + OLLAMA_TEMPLATE_RESERVE <= base.contextTokens);
  });

  it("rejects evidence that cannot fit without cutting a line", () => {
    assert.throws(() => budgetInvestigationContext({ ...base,
      windows: [windowFor("large.ts", ["x".repeat(4000)])] }), ContextBudgetError);
    assert.throws(() => budgetInvestigationContext({ ...base, question: "x".repeat(4000), windows: [] }), ContextBudgetError);
  });

  it("merges adjacent chunks and includes only relationships with selected evidence", () => {
    const result = budgetInvestigationContext({ ...base, contextTokens: 4096, windows: [
      windowFor("a.ts", Array.from({ length: 15 }, (_, i) => `invoice line ${i}`), 10),
      windowFor("b.ts", ["saved invoice"]),
    ], relationships: [
      { source: "a", target: "b", type: "CALLS", filePath: "a.ts", line: 12, targetFilePath: "b.ts" },
      { source: "x", target: "y", type: "CALLS", filePath: "missing.ts", line: 1 },
    ] });
    assert.equal(result.windows.find((window) => window.filePath === "a.ts")?.endLine, 24);
    assert.equal(result.relationships.length, 1);
  });

  it("omits oversized prior prose explicitly while retaining the prior question", () => {
    const result = budgetInvestigationContext({ ...base, previousQuestion: "Where is invoice?",
      previousAnswer: "x".repeat(4000), windows: [windowFor("a.ts", ["saved invoice"])] });
    assert.equal(result.previousAnswerOmitted, true);
    assert.match(result.user, /PREVIOUS QUESTION: Where is invoice/);
    assert.doesNotMatch(result.user, /x{100}/);
  });
});
