export function indexingFailureBanner(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `1 repository failed its last indexing run (${names[0]}).`;
  const visible = names.slice(0, 3).join(", ");
  const remainder = names.length > 3 ? `, +${names.length - 3} more` : "";
  return `${names.length} repositories failed their last indexing run (${visible}${remainder}).`;
}
