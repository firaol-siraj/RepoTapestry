/** Percentages are displayed only when the indexer supplied a valid measurement. */
export function reportedIndexingPercent(value: number | null | undefined): number | null {
  return Number.isInteger(value) && typeof value === "number" && value >= 0 && value <= 100
    ? value
    : null;
}
