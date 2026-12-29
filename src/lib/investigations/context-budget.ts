import { buildInvestigationQuery, scoreInvestigationExcerpt, type SourceWindow } from "./retrieval";

export interface ContextRelationship {
  readonly source: string;
  readonly target: string;
  readonly type: string;
  readonly filePath: string;
  readonly line: number;
  readonly targetFilePath?: string;
}

export const OLLAMA_TEMPLATE_RESERVE = 256;

// Qwen uses byte-level tokenization. Counting UTF-8 bytes conservatively avoids
// relying on a tokenizer for another model. Reserve additional chat template space.
export function estimateInputTokens(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export class ContextBudgetError extends Error {
  constructor() {
    super("The Ollama context cannot fit the question, instructions and a complete source chunk. Narrow the question or scope, or increase OLLAMA_CONTEXT_TOKENS if memory permits.");
    this.name = "ContextBudgetError";
  }
}

/** Merge only contiguous ranges from the same revision before rendering. */
function mergeAdjacentWindows(windows: readonly SourceWindow[]): SourceWindow[] {
  const merged: SourceWindow[] = [];
  for (const chunk of [...windows].sort((a, b) => a.filePath.localeCompare(b.filePath)
    || a.commitSha.localeCompare(b.commitSha) || a.startLine - b.startLine)) {
    const last = merged.at(-1);
    if (last && last.filePath === chunk.filePath && last.commitSha === chunk.commitSha && last.endLine + 1 === chunk.startLine) {
      merged[merged.length - 1] = { ...last, endLine: chunk.endLine, lines: [...last.lines, ...chunk.lines],
        ranking: (chunk.ranking?.score ?? 0) > (last.ranking?.score ?? 0) ? chunk.ranking : last.ranking };
    } else merged.push(chunk);
  }
  // Keep a file's source ranges in order while prioritizing relevant files.
  const priority = new Map<string, number>();
  const key = (window: SourceWindow) => `${window.filePath}\0${window.commitSha}`;
  for (const window of merged) priority.set(key(window), Math.max(priority.get(key(window)) ?? 0, window.ranking?.score ?? 0));
  return merged.sort((a, b) => (priority.get(key(b)) ?? 0) - (priority.get(key(a)) ?? 0)
    || a.filePath.localeCompare(b.filePath) || a.commitSha.localeCompare(b.commitSha) || a.startLine - b.startLine);
}

export function budgetInvestigationContext(input: {
  system: string;
  question: string;
  previousQuestion?: string;
  previousAnswer?: string;
  windows: readonly SourceWindow[];
  relationships: readonly ContextRelationship[];
  terms: readonly string[];
  contextTokens: number;
  outputTokens: number;
}) {
  // The observed runner truncated near half of a 4096-token context. Keep
  // input within that conservative ceiling as well as reserving output space.
  const inputLimit = Math.min(input.contextTokens - input.outputTokens, Math.floor(input.contextTokens / 2))
    - OLLAMA_TEMPLATE_RESERVE;
  const query = buildInvestigationQuery([input.question, ...input.terms].join(" "));
  const chunks = input.windows.flatMap((window, windowIndex) => {
    const result: Array<SourceWindow & { rank: number; score: number; reasons: string[]; matches: string[]; signature: string }> = [];
    for (let offset = 0; offset < window.lines.length; offset += 12) {
      const lines = window.lines.slice(offset, offset + 12);
      const startLine = window.startLine + offset;
      const anchor = window.ranking?.anchorLine;
      const hasAnchor = anchor !== undefined && anchor >= startLine && anchor < startLine + lines.length;
      const scored = scoreInvestigationExcerpt({ filePath: window.filePath, lines, terms: input.terms, query,
        anchorName: hasAnchor ? window.ranking?.anchorName : undefined, hasAnchor,
        preferred: window.ranking?.preferred,
        weight: window.ranking?.termWeights ? (matches) => matches.reduce((sum, term) =>
          sum + (window.ranking?.termWeights?.[term] ?? 1), 0) : undefined });
      // A path match alone should not make every fragment of a file equally relevant.
      const pathOnly = !scored.matches.length && !hasAnchor && !window.ranking?.preferred;
      const score = pathOnly ? scored.score * 0.25 : scored.score;
      const reasons = [...scored.reasons, ...(pathOnly && score ? ["path-only fragment"] : [])];
      const ranking = window.ranking ? { ...window.ranking, anchorLine: hasAnchor ? anchor : undefined,
        anchorName: hasAnchor ? window.ranking.anchorName : undefined } : undefined;
      result.push({ ...window, startLine, endLine: startLine + lines.length - 1, lines, ranking,
        rank: windowIndex, score, reasons, matches: scored.matches, signature: lines.join("\n").trim() });
    }
    return result;
  });
  chunks.sort((a, b) => b.score - a.score || a.rank - b.rank || a.startLine - b.startLine);

  let previousAnswer = input.previousAnswer;
  const render = (windows: readonly SourceWindow[], relationships: readonly ContextRelationship[]) => [
    `QUESTION: ${input.question}`,
    ...(input.previousQuestion ? [`PREVIOUS QUESTION: ${input.previousQuestion}`] : []),
    ...(previousAnswer ? [`PREVIOUS ANSWER FOR CONTEXT ONLY: ${previousAnswer}`] : []),
    `CONFIRMED RELATIONSHIPS: ${JSON.stringify(relationships.map(({ source, target, type, filePath, line }) => ({ source, target, type, filePath, line })))}`,
    "Only the following selected source windows are available.",
    ...windows.map((window) => `FILE: ${window.filePath} (${window.commitSha})\n${window.lines.map((line, index) => `${window.startLine + index}: ${line}`).join("\n")}`),
  ].join("\n\n");
  const size = (windows: readonly SourceWindow[], relationships: readonly ContextRelationship[]) =>
    estimateInputTokens(input.system) + estimateInputTokens(render(windows, relationships));
  // Prior generated prose is optional context. Preserve the question and source.
  if (size([], []) > Math.floor(inputLimit / 2)) previousAnswer = undefined;
  if (size([], []) > inputLimit) throw new ContextBudgetError();

  const selected: SourceWindow[] = [];
  const selectedChunks: typeof chunks = [];
  const decisions: Array<{ filePath: string; startLine: number; endLine: number; score: number;
    reasons: string[]; decision: "selected" | "context-limit" | "low-relevance" }> = [];
  let bestSelectedScore = -1;
  const remaining = [...chunks];
  const sameFile = (a: SourceWindow, b: SourceWindow) => a.filePath === b.filePath && a.commitSha === b.commitSha;
  const adjacent = (a: SourceWindow, b: SourceWindow) => sameFile(a, b)
    && (a.endLine + 1 === b.startLine || b.endLine + 1 === a.startLine);
  const priority = (chunk: (typeof chunks)[number]) => {
    const prior = selectedChunks.filter((other) => sameFile(chunk, other));
    const duplicate = chunk.signature.length >= 24 && selectedChunks.some((other) =>
      !sameFile(chunk, other) && other.signature === chunk.signature);
    if (!prior.length) {
      const globalCovered = new Set(selectedChunks.flatMap((other) => other.matches));
      const addsGlobalTerms = selectedChunks.length > 0 && chunk.matches.some((term) => !globalCovered.has(term));
      return chunk.score * (duplicate ? 0.5 : addsGlobalTerms ? 1.15 : 1);
    }
    const covered = new Set(prior.flatMap((other) => other.matches));
    const addsTerms = chunk.matches.some((term) => !covered.has(term));
    if (prior.some((other) => adjacent(chunk, other))) return chunk.score * (addsTerms ? 1 : 0.85);
    return chunk.score * (addsTerms ? 0.85 : 0.65);
  };
  while (remaining.length) {
    remaining.sort((a, b) => priority(b) - priority(a) || b.score - a.score || a.rank - b.rank || a.startLine - b.startLine);
    const chunk = remaining.shift()!;
    const ranking = { score: chunk.score, reasons: chunk.reasons,
      anchorLine: chunk.ranking?.anchorLine, anchorName: chunk.ranking?.anchorName, preferred: chunk.ranking?.preferred,
      termWeights: chunk.ranking?.termWeights };
    const window: SourceWindow = { filePath: chunk.filePath, commitSha: chunk.commitSha,
      startLine: chunk.startLine, endLine: chunk.endLine, lines: chunk.lines, ranking };
    const continuation = selected.some((other) => adjacent(window, other));
    if (chunk.score === 0 && (chunks[0]?.score ?? 0) > 0 && !continuation) {
      decisions.push({ filePath: chunk.filePath, startLine: chunk.startLine, endLine: chunk.endLine,
        score: 0, reasons: chunk.reasons, decision: "low-relevance" });
      continue;
    }
    // Charge for the same merged representation that will actually be sent.
    if (size(mergeAdjacentWindows([...selected, window]), []) <= inputLimit) {
      selected.push(window);
      selectedChunks.push(chunk);
      bestSelectedScore = Math.max(bestSelectedScore, chunk.score);
      decisions.push({ filePath: chunk.filePath, startLine: chunk.startLine, endLine: chunk.endLine,
        score: Number(chunk.score.toFixed(2)), reasons: chunk.reasons, decision: "selected" });
    } else decisions.push({ filePath: chunk.filePath, startLine: chunk.startLine, endLine: chunk.endLine,
      score: Number(chunk.score.toFixed(2)), reasons: chunk.reasons, decision: "context-limit" });
  }
  if (chunks.length && (!selected.length || bestSelectedScore < chunks[0]!.score)) {
    throw new ContextBudgetError();
  }

  const merged = mergeAdjacentWindows(selected);
  const relationships: ContextRelationship[] = [];
  for (const edge of input.relationships) {
    const sourcePresent = merged.some((window) => window.filePath === edge.filePath && window.startLine <= edge.line && window.endLine >= edge.line);
    const targetPresent = !edge.targetFilePath || merged.some((window) => window.filePath === edge.targetFilePath);
    if (sourcePresent && targetPresent && size(merged, [...relationships, edge]) <= inputLimit) relationships.push(edge);
  }
  const user = render(merged, relationships);
  return {
    user, windows: merged, relationships,
    decisions,
    estimatedInputTokens: estimateInputTokens(input.system) + estimateInputTokens(user), inputLimit,
    totalChunks: chunks.length, selectedChunks: selected.length,
    omittedChunks: chunks.length - selected.length,
    contextLimitOmittedChunks: decisions.filter((decision) => decision.decision === "context-limit").length,
    lowRelevanceOmittedChunks: decisions.filter((decision) => decision.decision === "low-relevance").length,
    omittedRelationships: input.relationships.length - relationships.length,
    previousAnswerOmitted: Boolean(input.previousAnswer && !previousAnswer),
  };
}
