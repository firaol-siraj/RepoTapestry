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

export interface CompactVerifiedNote {
  readonly id: string;
  readonly filePath: string;
  readonly summary: string;
  readonly citationIndices: readonly number[];
  readonly symbol?: string;
}

export interface StageContextBudgetResult {
  readonly user: string;
  readonly windows: SourceWindow[];
  readonly relationships: ContextRelationship[];
  readonly includedNotes: CompactVerifiedNote[];
  readonly omittedNotes: number;
  readonly splitWindows: number;
  readonly omittedWindows: number;
  readonly estimatedInputTokens: number;
  readonly inputLimit: number;
}

function fitWindowToBudget(
  window: SourceWindow,
  canFit: (candidate: SourceWindow) => boolean,
): { fitted: SourceWindow | null; wasSplit: boolean } {
  if (canFit(window)) {
    return { fitted: window, wasSplit: false };
  }
  if (!window.lines.length) {
    return { fitted: null, wasSplit: false };
  }

  // Center around anchorLine if present within the window; otherwise start from the top.
  const anchorOffset = window.ranking?.anchorLine !== undefined
    && window.ranking.anchorLine >= window.startLine
    && window.ranking.anchorLine <= window.endLine
    ? window.ranking.anchorLine - window.startLine
    : 0;

  let lo = anchorOffset;
  let hi = anchorOffset;
  const makeSlice = (startIdx: number, endIdx: number): SourceWindow => ({
    ...window,
    startLine: window.startLine + startIdx,
    endLine: window.startLine + endIdx,
    lines: window.lines.slice(startIdx, endIdx + 1),
  });

  if (!canFit(makeSlice(lo, hi))) {
    // Try line 0 in case anchor line itself was unusually long.
    if (anchorOffset !== 0 && canFit(makeSlice(0, 0))) {
      lo = 0;
      hi = 0;
    } else {
      return { fitted: null, wasSplit: false };
    }
  }

  // Expand symmetrically around anchor at exact line boundaries until budget is reached.
  while (lo > 0 || hi < window.lines.length - 1) {
    let expanded = false;
    if (hi < window.lines.length - 1 && canFit(makeSlice(lo, hi + 1))) {
      hi += 1;
      expanded = true;
    }
    if (lo > 0 && canFit(makeSlice(lo - 1, hi))) {
      lo -= 1;
      expanded = true;
    }
    if (!expanded) break;
  }

  return { fitted: makeSlice(lo, hi), wasSplit: true };
}

/**
 * Stage-scoped context budgeting for multi-stage investigations.
 * - Fits 1-3 focused source windows with line-boundary splitting if a window exceeds remaining budget.
 * - Reserves bounded space for compact verified notes from prior stages.
 * - Filters confirmed relationships to those grounded in selected windows (or prior stage files).
 * - Only throws ContextBudgetError if system + question alone exceed inputLimit.
 */
export function budgetStageContext(input: {
  system: string;
  question: string;
  stageLabel?: string;
  verifiedNotes?: readonly CompactVerifiedNote[];
  priorFilePaths?: readonly string[];
  windows: readonly SourceWindow[];
  relationships: readonly ContextRelationship[];
  contextTokens: number;
  outputTokens: number;
  maxWindows?: number;
  prioritizeNotes?: boolean;
}): StageContextBudgetResult {
  const inputLimit = Math.min(input.contextTokens - input.outputTokens, Math.floor(input.contextTokens / 2))
    - OLLAMA_TEMPLATE_RESERVE;
  const maxWindows = Math.max(1, Math.min(input.maxWindows ?? 3, 3));

  const render = (
    windows: readonly SourceWindow[],
    relationships: readonly ContextRelationship[],
    notes: readonly CompactVerifiedNote[],
  ) => [
    ...(input.stageLabel ? [`STAGE: ${input.stageLabel}`] : []),
    `QUESTION: ${input.question}`,
    ...(notes.length
      ? [`VERIFIED NOTES FROM PRIOR STAGES:\n${notes.map((n) => `- [${n.citationIndices.join(",")}] ${n.filePath}${n.symbol ? ` (${n.symbol})` : ""}: ${n.summary}`).join("\n")}`]
      : []),
    ...(relationships.length
      ? [`CONFIRMED RELATIONSHIPS: ${JSON.stringify(relationships.map(({ source, target, type, filePath, line }) => ({ source, target, type, filePath, line })))}`]
      : []),
    "Only the following selected source windows are available.",
    ...windows.map((window) => `FILE: ${window.filePath} (${window.commitSha})\n${window.lines.map((line, index) => `${window.startLine + index}: ${line}`).join("\n")}`),
  ].join("\n\n");

  const size = (
    windows: readonly SourceWindow[],
    relationships: readonly ContextRelationship[],
    notes: readonly CompactVerifiedNote[],
  ) => estimateInputTokens(input.system) + estimateInputTokens(render(windows, relationships, notes));

  if (size([], [], []) > inputLimit) {
    throw new ContextBudgetError();
  }

  // Cap verified notes so source windows always have room during extraction;
  // during synthesis (prioritizeNotes or no windows), allow notes up to inputLimit.
  const baseSize = size([], [], []);
  const noteCeiling = input.prioritizeNotes || input.windows.length === 0
    ? inputLimit
    : baseSize + Math.floor((inputLimit - baseSize) * 0.45);
  const includedNotes: CompactVerifiedNote[] = [];
  const rawNotes = input.verifiedNotes ?? [];
  for (const note of rawNotes) {
    if (size([], [], [...includedNotes, note]) <= noteCeiling) {
      includedNotes.push(note);
    }
  }
  const omittedNotes = rawNotes.length - includedNotes.length;

  // Sort candidate windows by score descending, preferring distinct files.
  const sortedCandidates = [...input.windows].sort(
    (a, b) => (b.ranking?.score ?? 0) - (a.ranking?.score ?? 0)
      || a.filePath.localeCompare(b.filePath)
      || a.startLine - b.startLine,
  );
  const prioritized: SourceWindow[] = [];
  const deferred: SourceWindow[] = [];
  const seenFiles = new Set<string>();
  for (const w of sortedCandidates) {
    if (!seenFiles.has(w.filePath)) {
      seenFiles.add(w.filePath);
      prioritized.push(w);
    } else {
      deferred.push(w);
    }
  }
  const orderedCandidates = [...prioritized, ...deferred];

  const selected: SourceWindow[] = [];
  let splitWindows = 0;
  let omittedWindows = 0;

  for (const candidate of orderedCandidates) {
    if (selected.length >= maxWindows) {
      omittedWindows += 1;
      continue;
    }
    const { fitted, wasSplit } = fitWindowToBudget(candidate, (slice) =>
      size(mergeAdjacentWindows([...selected, slice]), [], includedNotes) <= inputLimit,
    );
    if (fitted) {
      selected.push(fitted);
      if (wasSplit) splitWindows += 1;
    } else {
      omittedWindows += 1;
    }
  }

  const merged = mergeAdjacentWindows(selected);
  const priorPaths = new Set(input.priorFilePaths ?? []);
  const relationships: ContextRelationship[] = [];
  for (const edge of input.relationships) {
    const sourcePresent = merged.some(
      (window) => window.filePath === edge.filePath && window.startLine <= edge.line && window.endLine >= edge.line,
    );
    const targetPresent = !edge.targetFilePath
      || merged.some((window) => window.filePath === edge.targetFilePath)
      || priorPaths.has(edge.targetFilePath);
    if (sourcePresent && targetPresent && size(merged, [...relationships, edge], includedNotes) <= inputLimit) {
      relationships.push(edge);
    }
  }

  const user = render(merged, relationships, includedNotes);
  return {
    user,
    windows: merged,
    relationships,
    includedNotes,
    omittedNotes,
    splitWindows,
    omittedWindows,
    estimatedInputTokens: estimateInputTokens(input.system) + estimateInputTokens(user),
    inputLimit,
  };
}
