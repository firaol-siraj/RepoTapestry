import type { ArchitectureGraphNode, ArchitectureLayer } from "@/lib/architecture/types";

export type SymbolCategory = "all" | ArchitectureLayer;

export const SYMBOL_CATEGORIES: readonly SymbolCategory[] = [
  "all", "UI", "API", "Service", "Data", "Unassigned",
];

export function symbolCategoryLabel(category: SymbolCategory): string {
  return category === "all" ? "All categories" : category === "Unassigned" ? "Unclassified" : category;
}

export function inSymbolCategory(node: ArchitectureGraphNode, category: SymbolCategory): boolean {
  return category === "all" || node.layer === category;
}

export function findSymbolGraphNode(
  nodes: readonly ArchitectureGraphNode[], path: string, snippet: string, query: string,
): ArchitectureGraphNode | undefined {
  const term = query.trim().toLowerCase();
  const candidates = nodes.filter((node) => {
    if (node.path !== path || !node.name || !node.name.toLowerCase().includes(term)) return false;
    const start = snippet.indexOf(node.name);
    if (start < 0) return false;
    const identifier = /[A-Za-z0-9_$]/;
    return !identifier.test(snippet[start - 1] ?? "") &&
      !identifier.test(snippet[start + node.name.length] ?? "");
  });
  const exact = candidates.filter((node) => node.name.toLowerCase() === term);
  return exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : undefined;
}
