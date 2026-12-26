export type SearchScope = "all" | "code" | "symbols" | "files";

export type MatchRange = readonly [start: number, end: number];

export interface SearchMatchItem {
  readonly line: number;
  readonly isDefinition: boolean;
  readonly snippet: string;
  readonly ranges: readonly MatchRange[];
}

export interface SearchResultGroup {
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly language: string;
  readonly commit: string | null;
  readonly indexedAt: string | null;
  readonly stale: string | null;
  readonly matchCount: number;
  readonly matches: readonly SearchMatchItem[];
}

export interface PartialIndexingRepo {
  readonly repositoryId: string;
  readonly repo: string;
  readonly status: "PENDING" | "INDEXING" | "FAILED" | "NEEDS_REFRESH";
}

export interface CodeSearchResponse {
  readonly query: string;
  readonly tookMs: number;
  readonly totalMatches: number;
  readonly totalFiles: number;
  readonly truncated?: boolean;
  readonly partial: {
    readonly repos: readonly PartialIndexingRepo[];
  };
  readonly groups: readonly SearchResultGroup[];
  readonly nextCursor: string | null;
}

export interface FilePreviewLine {
  readonly n: number;
  readonly text: string;
}

export interface FilePreviewSymbol {
  readonly name: string;
  readonly kind: string;
  readonly line: number;
}

export interface FilePreviewResponse {
  readonly repositoryId: string;
  readonly repo: string;
  readonly path: string;
  readonly branch: string;
  readonly commit: string | null;
  readonly language: string;
  readonly totalLines: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly lines: readonly FilePreviewLine[];
  readonly matchedLines: readonly number[];
  readonly symbols: readonly FilePreviewSymbol[];
  readonly binary?: boolean;
  readonly truncated?: boolean;
}

export interface SymbolReferenceItem {
  readonly line: number;
  readonly snippet: string;
  readonly isDefinition: boolean;
  readonly verified?: boolean;
}

export interface SymbolReferenceGroup {
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly references: readonly SymbolReferenceItem[];
}

export interface SymbolReferencesResponse {
  readonly repo: string;
  readonly commit?: string | null;
  readonly symbol: string;
  readonly kind: string;
  readonly definedAtLine: number | null;
  readonly totalReferences: number;
  readonly verifiedReferences?: number;
  readonly totalFiles: number;
  readonly truncated?: boolean;
  readonly groups: readonly SymbolReferenceGroup[];
}

export interface SearchFacetsResponse {
  readonly repositories: readonly {
    readonly id: string;
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly indexingStatus: "PENDING" | "INDEXING" | "READY" | "FAILED";
    readonly contentIndexed: boolean;
  }[];
  readonly languages: readonly string[];
  readonly branches: readonly string[];
}

export interface CodeSearchQueryParams {
  readonly q: string;
  readonly scope: SearchScope;
  readonly repos: readonly string[];
  readonly langs: readonly string[];
  readonly path: string;
  readonly branch: string | readonly string[];
  readonly caseSensitive: boolean;
  readonly regex: boolean;
  readonly cursor?: string | null;
  readonly limit?: number;
}
