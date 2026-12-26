import { RE2JS, RE2JSException } from "re2js";
import type { MatchRange } from "@/lib/search/types";

export const MAX_REGEX_LENGTH = 160;
export const DEFAULT_MAX_LINE_MATCHES = 12;

/**
 * Formats an RE2JS compilation error into an actionable, user-facing validation message.
 */
function formatRe2CompileError(error: unknown): string {
  const raw =
    error instanceof RE2JSException || error instanceof Error
      ? error.message
      : "Invalid regular expression.";

  const detail = raw.replace(/^error parsing regexp:\s*/i, "").trim();

  if (/invalid or unsupported Perl syntax/i.test(detail) || /\(\?<[=!]/.test(detail)) {
    return `Lookarounds and Perl-only regex extensions are not supported in linear-time RE2 mode (${detail}).`;
  }

  if (/invalid escape sequence:\s*`\\(?:[1-9]|k)/i.test(detail)) {
    return `Backreferences are not supported in linear-time RE2 mode (${detail}).`;
  }

  if (!detail) {
    return "Invalid regular expression.";
  }

  return `Invalid regular expression: ${detail}.`;
}

/**
 * Validates and compiles a user-supplied regular expression using RE2JS
 * (linear-time finite-automaton engine, immune to catastrophic backtracking).
 *
 * Throws an `Error` with an actionable message if the pattern exceeds
 * `MAX_REGEX_LENGTH` or uses syntax unsupported by RE2. Never falls back to
 * native `RegExp`.
 */
export function compileRe2Regex(pattern: string, caseSensitive: boolean): RE2JS {
  if (pattern.length > MAX_REGEX_LENGTH) {
    throw new Error(`Regular expression is too long (max ${MAX_REGEX_LENGTH} characters).`);
  }

  const flags = caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE;
  try {
    return RE2JS.compile(pattern, flags);
  } catch (error) {
    throw new Error(formatRe2CompileError(error));
  }
}

/**
 * Validates a regular expression against `MAX_REGEX_LENGTH` and RE2JS syntax.
 * Usable in both browser and server environments.
 *
 * Returns an actionable error message string if invalid/unsupported, or `null` if valid.
 */
export function validateSafeRegexPattern(pattern: string): string | null {
  if (!pattern) return null;
  try {
    compileRe2Regex(pattern, true);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid regular expression.";
  }
}

/**
 * Finds non-empty match ranges `[start, end]` on a single line using RE2JS.
 * Zero-length matches are skipped from highlight ranges without causing infinite
 * loops or skipping subsequent non-empty matches.
 */
export function findRe2MatchRanges(
  line: string,
  compiledRegex: RE2JS,
  maxMatches: number = DEFAULT_MAX_LINE_MATCHES,
): MatchRange[] {
  const ranges: MatchRange[] = [];
  const matcher = compiledRegex.matcher(line);
  while (matcher.find()) {
    const start = matcher.start();
    const end = matcher.end();
    if (end > start) {
      ranges.push([start, end]);
      if (ranges.length >= maxMatches) break;
    }
  }
  return ranges;
}
