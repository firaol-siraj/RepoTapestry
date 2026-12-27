import { compileRe2Regex, DEFAULT_MAX_LINE_MATCHES, findRe2MatchRanges } from "@/lib/search/safe-regex";
import type { MatchRange } from "@/lib/search/types";

/** Preview lines retain indentation, while search snippets have trimmed offsets. */
export function createPreviewHighlighter(
  query: string, caseSensitive: boolean, regex: boolean,
): (line: string) => MatchRange[] {
  const term = query.trim().split(/\s+/)
    .filter((token) => !/^(repo:|lang:|path:|branch:).+/i.test(token)).join(" ");
  if (!term) return () => [];
  if (regex) {
    try {
      const compiled = compileRe2Regex(term, caseSensitive);
      return (line: string): MatchRange[] => findRe2MatchRanges(line, compiled);
    } catch {
      return () => [];
    }
  }
  const needle = caseSensitive ? term : term.toLowerCase();
  return (line: string): MatchRange[] => {
    const haystack = caseSensitive ? line : line.toLowerCase();
    const ranges: MatchRange[] = [];
    let offset = 0;
    while (ranges.length < DEFAULT_MAX_LINE_MATCHES) {
      const index = haystack.indexOf(needle, offset);
      if (index < 0) break;
      ranges.push([index, index + needle.length]);
      offset = index + needle.length;
    }
    return ranges;
  };
}
