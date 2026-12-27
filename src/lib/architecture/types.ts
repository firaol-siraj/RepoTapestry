export type ArchitectureLayer = "UI" | "API" | "Service" | "Data" | "Unassigned";
export type ArchitectureDepth = "modules" | "symbols";
export type EdgeConfidence = "verified" | "inferred";

export interface ArchitectureGraphNode {
  readonly id: string;
  readonly name: string;
  readonly layer: ArchitectureLayer;
  readonly bandLayer: Exclude<ArchitectureLayer, "Unassigned">;
  readonly fileCount: number;
  readonly path: string;
  readonly kind?: string;
  readonly startLine?: number | null;
  readonly inferred?: boolean;
  readonly truncated?: boolean;
}

export interface ArchitectureGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly confidence: EdgeConfidence;
  readonly count: number;
}

export interface ArchitectureGraphResponse {
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly repo: string;
  readonly ref: string;
  readonly commit: string | null;
  readonly indexedAt: string | null;
  readonly indexingStatus: "PENDING" | "INDEXING" | "READY" | "FAILED";
  readonly contentIndexed: boolean;
  readonly stale: string | null;
  readonly depth: ArchitectureDepth;
  readonly layers: readonly Exclude<ArchitectureLayer, "Unassigned">[];
  readonly nodes: readonly ArchitectureGraphNode[];
  readonly edges: readonly ArchitectureGraphEdge[];
  readonly totals: {
    readonly nodes: number;
    readonly edges: number;
  };
  readonly truncated: boolean;
  readonly symbolPagination?: {
    readonly offset: number;
    readonly nextCursor: string | null;
    readonly edgesTruncated: boolean;
  };
}

export interface ArchitectureSnippetLine {
  readonly n: number;
  readonly text: string;
  readonly active?: boolean;
}

export interface ArchitectureModuleDetailResponse {
  readonly id: string;
  readonly name: string;
  readonly layer: ArchitectureLayer;
  readonly summary: string | null;
  readonly fileCount: number;
  readonly path: string;
  readonly usedBy: readonly {
    readonly id: string;
    readonly name: string;
  }[];
  readonly dependsOn: readonly {
    readonly id: string;
    readonly name: string;
    readonly confidence: EdgeConfidence;
  }[];
  readonly evidence: {
    readonly path: string | null;
    readonly line: number | null;
    readonly snippet: readonly ArchitectureSnippetLine[];
    readonly unavailableReason?: string;
  };
}

export interface ArchitectureEdgeDetailResponse {
  readonly id: string;
  readonly from: { readonly id: string; readonly name: string };
  readonly to: { readonly id: string; readonly name: string };
  readonly type: string;
  readonly confidence: EdgeConfidence;
  readonly count: number;
  readonly evidence: readonly {
    readonly path: string;
    readonly startLine: number | null;
    readonly endLine: number | null;
    readonly snippet: readonly ArchitectureSnippetLine[];
    readonly unavailableReason?: string;
  }[];
}

export interface ArchitecturePathResponse {
  readonly from: string;
  readonly to: string;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly hops: number;
}

export interface ArchitectureRevisionOption {
  readonly id: string;
  readonly commitSha: string;
  readonly branch: string | null;
  readonly indexingStatus: string;
  readonly indexedAt: string | null;
}
