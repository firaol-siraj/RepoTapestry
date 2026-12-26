import type { ArchitectureGraphNode, ArchitectureLayer } from "@/lib/architecture/types";

export interface LayerMeta {
  readonly id: ArchitectureLayer;
  readonly label: string;
  readonly shortLabel: string;
  readonly dotColor: string;
  readonly badgeClass: string;
  readonly description: string;
}

export const ALL_LAYERS: readonly ArchitectureLayer[] = [
  "UI",
  "API",
  "Service",
  "Data",
  "Unassigned",
];

export const LAYER_META: Readonly<Record<ArchitectureLayer, LayerMeta>> = {
  UI: {
    id: "UI",
    label: "UI",
    shortLabel: "UI",
    dotColor: "#FBBF24",
    badgeClass: "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]",
    description: "Pages, views, and interactive interface components.",
  },
  API: {
    id: "API",
    label: "API",
    shortLabel: "API",
    dotColor: "#38BDF8",
    badgeClass: "border-[#BAE6FD] bg-[#F0F9FF] text-[#0369A1]",
    description: "HTTP routes, controllers, webhooks, and API endpoints.",
  },
  Service: {
    id: "Service",
    label: "Service",
    shortLabel: "Service",
    dotColor: "#7D84FF",
    badgeClass: "border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]",
    description: "Business logic, domain services, jobs, and orchestration.",
  },
  Data: {
    id: "Data",
    label: "Data",
    shortLabel: "Data",
    dotColor: "#34D399",
    badgeClass: "border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]",
    description: "Database models, schemas, migrations, and data access.",
  },
  Unassigned: {
    id: "Unassigned",
    label: "Unclassified",
    shortLabel: "Unclassified",
    dotColor: "#727183",
    badgeClass: "border-[#E5E3EE] bg-[#F5F5FA] text-[#5D5C70]",
    description: "Shared utilities or files without a dominant layer signal.",
  },
};

export interface EdgeTypeMeta {
  readonly type: string;
  readonly label: string;
  readonly description: string;
}

export const SUPPORTED_EDGE_TYPES: readonly EdgeTypeMeta[] = [
  {
    type: "IMPORTS",
    label: "Imports",
    description: "Imports modules, types, or exports from the target.",
  },
  {
    type: "CALLS",
    label: "Calls",
    description: "Invokes functions, methods, or components in the target.",
  },
  {
    type: "REFERENCES",
    label: "References",
    description: "References a symbol, type, or interface in the target.",
  },
  {
    type: "EXPORTS",
    label: "Exports",
    description: "Re-exports or exposes symbols from the target.",
  },
  {
    type: "DEPENDS_ON",
    label: "Depends on",
    description: "Architectural dependency detected between modules.",
  },
];

export function getEdgeTypeLabel(type: string): string {
  const found = SUPPORTED_EDGE_TYPES.find((e) => e.type === type);
  if (found) return found.label;
  return type
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function getEdgeTypeDescription(type: string): string {
  const found = SUPPORTED_EDGE_TYPES.find((e) => e.type === type);
  return found?.description ?? "Relationship detected during source analysis.";
}

export const SUPPORTED_SYMBOL_KINDS: ReadonlyArray<{
  readonly kind: string;
  readonly label: string;
}> = [
  { kind: "FUNCTION", label: "Function" },
  { kind: "COMPONENT", label: "Component" },
  { kind: "CLASS", label: "Class" },
  { kind: "METHOD", label: "Method" },
  { kind: "INTERFACE", label: "Interface" },
  { kind: "TYPE_ALIAS", label: "Type" },
  { kind: "ENUM", label: "Enum" },
  { kind: "PROPERTY", label: "Property" },
  { kind: "NAMESPACE", label: "Namespace" },
];

export function formatSymbolKind(kind?: string | null): string {
  if (!kind) return "Symbol";
  const found = SUPPORTED_SYMBOL_KINDS.find((k) => k.kind === kind);
  if (found) return found.label;
  return kind
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function describeModuleRole(node: ArchitectureGraphNode): string {
  const layerText =
    node.layer === "Unassigned"
      ? "Unclassified architectural group"
      : `${LAYER_META[node.layer].label} layer module (${LAYER_META[node.layer].description.toLowerCase().replace(/\.$/, "")})`;
  const locationText =
    node.path === "." ? "at the repository root" : `located at ${node.path}`;
  return `${layerText} ${locationText}, containing ${node.fileCount} ${
    node.fileCount === 1 ? "indexed source file" : "indexed source files"
  }.`;
}

export function describeSymbolRole(node: ArchitectureGraphNode): string {
  const kindLabel = formatSymbolKind(node.kind);
  const layerLabel = LAYER_META[node.layer].label;
  return `${kindLabel} symbol classified under the ${layerLabel} layer, defined in ${node.path}.`;
}
