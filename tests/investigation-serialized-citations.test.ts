import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildInvestigationQuery, rankSourceWindows } from "../src/lib/investigations/retrieval";
import { budgetInvestigationContext } from "../src/lib/investigations/context-budget";
import { localInvestigationOutputSchema, verifyModelOutput } from "../src/lib/services/investigation-pipeline-service";

function fixture() {
  const question = "How does date formatting work?";
  const query = buildInvestigationQuery(question);
  const { windows } = rankSourceWindows([{
    filePath: "src/date-format.ts", commitSha: "abc",
    content: 'export function formatDate() {\r\n  return "yyyy-MM-dd";\r\n}',
  }], query.terms, [], [], query);
  const budget = budgetInvestigationContext({ system: "Return JSON.", question, windows,
    relationships: [], terms: query.terms, contextTokens: 4096, outputTokens: 1024 });
  const files = new Map<string, { commitSha: string; lines: string[]; ranges: Array<{ start: number; end: number }> }>();
  for (const window of budget.windows) {
    const file = files.get(window.filePath) ?? { commitSha: window.commitSha, lines: [], ranges: [] };
    window.lines.forEach((line, index) => { file.lines[window.startLine - 1 + index] = line; });
    file.ranges.push({ start: window.startLine, end: window.endLine });
    files.set(window.filePath, file);
  }
  const sourceLines = budget.user.split("\n");
  const serializedLine = sourceLines.find((line) => line.startsWith("2: "));
  const firstLine = sourceLines.find((line) => line.startsWith("1: "));
  assert.ok(serializedLine);
  assert.ok(firstLine);
  return { files, serializedLine, firstLine };
}

function response(quote: string) {
  return localInvestigationOutputSchema.parse({
    shortAnswer: [{ text: "Date format", citationIndex: 1, claim: { kind: "source" } }], steps: [],
    citations: [{ index: 1, filePath: "src/date-format.ts", startLine: 2, endLine: 2, quote }],
  });
}

describe("serialized source citations", () => {
  it("resolves a verbatim numbered line copied from the actual prompt to source text", () => {
    const { files, serializedLine } = fixture();
    const result = verifyModelOutput(response(serializedLine), files, []);
    assert.equal(result.shortAnswer.length, 1);
    assert.match(result.shortAnswer[0]?.text ?? "", /src\/date-format\.ts:2/);
    assert.doesNotMatch(result.shortAnswer[0]?.text ?? "", /2: +return/);
    assert.equal(result.verifiedCitations[0]?.snippet, '  return "yyyy-MM-dd";');
  });

  it("rejects altered text and incorrect displayed line numbers", () => {
    const { files, serializedLine } = fixture();
    for (const quote of [serializedLine.replace(/^2:/, "3:"), serializedLine.replace("yyyy-MM-dd", "invented")]) {
      const result = verifyModelOutput(response(quote), files, []);
      assert.equal(result.shortAnswer.length, 0);
      assert.equal(result.rejectionReasons["quote-mismatch"], 1);
    }
  });

  it("resolves multiple numbered lines and citation IDs without relying on array order", () => {
    const { files, firstLine, serializedLine } = fixture();
    const output = localInvestigationOutputSchema.parse({
      shortAnswer: [
        { text: "First", citationIndex: 9, claim: { kind: "source" } },
        { text: "Second", citationIndex: 3, claim: { kind: "source" } },
      ], steps: [], citations: [
        { index: 3, filePath: "src/date-format.ts", startLine: 2, endLine: 2, quote: serializedLine },
        { index: 9, filePath: "src/date-format.ts", startLine: 1, endLine: 2, quote: `${firstLine}\r\n${serializedLine}` },
      ],
    });
    const result = verifyModelOutput(output, files, []);
    assert.deepEqual(result.shortAnswer.map((answer) => answer.citationIndex), [9, 3]);
    assert.equal(result.verifiedCitations.length, 2);
    assert.match(result.shortAnswer[0]?.text ?? "", /formatDate/);
    assert.deepEqual(result.rejectionReasons, {});
  });
});
