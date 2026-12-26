import type { SearchResultGroup } from "@/lib/search/types";

export interface SelectedResultTarget {
  readonly group: SearchResultGroup;
  readonly key: string;
  readonly line: number;
}

/**
 * Resolves which result group and line should be selected after a non-cursor search completes.
 * When `preserveKey` is provided (e.g. from a deep-linked `?file=` URL parameter),
 * keeps that file and `preferredLine` if it appears in `groups`, otherwise falls back to `groups[0]`.
 */
export function resolveSearchResultSelection(
  groups: readonly SearchResultGroup[],
  preserveKey: string | null,
  preferredLine: number,
): SelectedResultTarget | null {
  if (!groups.length) return null;

  if (preserveKey) {
    const matched = groups.find(
      (g) => `${g.repo}:${g.path}`.toLowerCase() === preserveKey.toLowerCase(),
    );
    if (matched) {
      return {
        group: matched,
        key: `${matched.repo}:${matched.path}`,
        line: preferredLine > 0 ? preferredLine : (matched.matches[0]?.line ?? 1),
      };
    }
  }

  const first = groups[0]!;
  return {
    group: first,
    key: `${first.repo}:${first.path}`,
    line: first.matches[0]?.line ?? 1,
  };
}

/**
 * Formats a clear, user-facing preview error message for HTTP failure responses.
 */
export function formatPreviewErrorMessage(status: number, apiMessage?: string | null): string {
  if (apiMessage && apiMessage.trim().length > 0) {
    return apiMessage;
  }
  if (status === 404) {
    return "This file or indexed revision is no longer available in the index.";
  }
  if (status === 409) {
    return "Indexed symbol graph and file contents are from different revisions. Re-index to view this file.";
  }
  return "Unable to load file preview. Try again.";
}
