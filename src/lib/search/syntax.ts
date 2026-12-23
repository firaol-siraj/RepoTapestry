import type { MatchRange } from "@/lib/search/types";

export type SyntaxTokenClass = "syn-kw" | "syn-fn" | "syn-type" | "syn-str" | "syn-cm" | null;

export interface StyledCodeSegment {
  readonly text: string;
  readonly syntaxClass: SyntaxTokenClass;
  readonly isMatch: boolean;
  readonly isSecondaryMatch: boolean;
}

const KEYWORDS = new Set([
  "import",
  "export",
  "from",
  "function",
  "const",
  "let",
  "var",
  "return",
  "if",
  "else",
  "try",
  "catch",
  "throw",
  "new",
  "await",
  "async",
  "type",
  "interface",
  "enum",
  "class",
  "extends",
  "implements",
  "as",
  "typeof",
  "keyof",
  "readonly",
  "true",
  "false",
  "null",
  "undefined",
  "void",
]);

const TYPES = new Set([
  "string",
  "number",
  "boolean",
  "Buffer",
  "Promise",
  "Record",
  "Request",
  "Response",
  "NextFunction",
  "StripeEvent",
  "WebhookSignatureError",
  "Error",
  "Date",
  "Map",
  "Set",
]);

interface RawToken {
  readonly start: number;
  readonly end: number;
  readonly syntaxClass: SyntaxTokenClass;
}

/**
 * Lightweight, safe syntax tokenizer for TypeScript/JS and general code lines.
 * Returns range classifications without HTML injection.
 */
function tokenizeSyntax(line: string): readonly RawToken[] {
  const tokens: RawToken[] = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
    tokens.push({ start: 0, end: line.length, syntaxClass: "syn-cm" });
    return tokens;
  }

  const pattern = /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/\/.*$|\/\*.*?\*\/|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(line)) !== null) {
    const value = match[0];
    const start = match.index;
    const end = start + value.length;

    if (value.startsWith("'") || value.startsWith('"') || value.startsWith("`")) {
      tokens.push({ start, end, syntaxClass: "syn-str" });
    } else if (value.startsWith("//") || value.startsWith("/*")) {
      tokens.push({ start, end, syntaxClass: "syn-cm" });
    } else if (KEYWORDS.has(value)) {
      tokens.push({ start, end, syntaxClass: "syn-kw" });
    } else if (TYPES.has(value) || /^[A-Z][A-Za-z0-9_]*$/.test(value)) {
      tokens.push({ start, end, syntaxClass: "syn-type" });
    } else if (line[end] === "(") {
      tokens.push({ start, end, syntaxClass: "syn-fn" });
    }
  }

  return tokens;
}

/**
 * Merges syntax tokens, server match ranges, and optional secondary symbol token
 * highlights into non-overlapping segments for safe React rendering.
 */
export function buildHighlightedCodeSegments(
  line: string,
  matchRanges: readonly MatchRange[] = [],
  secondaryToken: string | null = null,
): readonly StyledCodeSegment[] {
  if (!line.length) {
    return [{ text: " ", syntaxClass: null, isMatch: false, isSecondaryMatch: false }];
  }

  const syntaxTokens = tokenizeSyntax(line);
  const secondaryRanges: MatchRange[] = [];
  if (secondaryToken && secondaryToken.length >= 2) {
    let idx = 0;
    while ((idx = line.indexOf(secondaryToken, idx)) !== -1) {
      const before = idx === 0 ? " " : line[idx - 1] ?? " ";
      const after = line[idx + secondaryToken.length] ?? " ";
      if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) {
        secondaryRanges.push([idx, idx + secondaryToken.length]);
      }
      idx += secondaryToken.length;
    }
  }

  const boundaries = new Set<number>([0, line.length]);
  for (const token of syntaxTokens) {
    boundaries.add(Math.max(0, Math.min(line.length, token.start)));
    boundaries.add(Math.max(0, Math.min(line.length, token.end)));
  }
  for (const [start, end] of matchRanges) {
    boundaries.add(Math.max(0, Math.min(line.length, start)));
    boundaries.add(Math.max(0, Math.min(line.length, end)));
  }
  for (const [start, end] of secondaryRanges) {
    boundaries.add(Math.max(0, Math.min(line.length, start)));
    boundaries.add(Math.max(0, Math.min(line.length, end)));
  }

  const sorted = [...boundaries].sort((a, b) => a - b);
  const segments: StyledCodeSegment[] = [];

  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i]!;
    const end = sorted[i + 1]!;
    if (start >= end) continue;

    const syntax = syntaxTokens.find((t) => start >= t.start && end <= t.end)?.syntaxClass ?? null;
    const isMatch = matchRanges.some(([ms, me]) => start >= ms && end <= me);
    const isSecondaryMatch = secondaryRanges.some(([ss, se]) => start >= ss && end <= se);

    segments.push({
      text: line.slice(start, end),
      syntaxClass: syntax,
      isMatch,
      isSecondaryMatch,
    });
  }

  return segments;
}
