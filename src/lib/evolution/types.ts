export type EvolutionChangeStatus = "EVIDENCE_CHANGED" | "MAY_BE_AFFECTED" | "CITED_CODE_UNCHANGED";
export type EvolutionFileStatus = "ADDED" | "MODIFIED" | "DELETED";
export type EvolutionSymbolChange = "ADDED" | "MODIFIED" | "DELETED";
export type EvolutionLayer = "UI" | "API" | "Service" | "Data";

export interface EvolutionModule {
  readonly name: string;
  readonly layer: EvolutionLayer;
}

export interface EvolutionCommitFile {
  readonly path: string;
  readonly status: EvolutionFileStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly module: EvolutionModule | null;
}

export interface EvolutionSymbol {
  readonly name: string;
  readonly change: EvolutionSymbolChange;
  readonly path: string;
}

export interface EvolutionDiffLine {
  readonly kind: "hunk" | "context" | "added" | "deleted";
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly text: string;
}

export interface EvolutionDiff {
  readonly path: string;
  readonly lines: readonly EvolutionDiffLine[];
}

export interface EvolutionInvestigationImpact {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly status: EvolutionChangeStatus;
  readonly citeId?: string;
}

export interface EvolutionDependencyChange {
  readonly packageName: string;
  readonly change: "ADDED" | "REMOVED" | "UPDATED";
  readonly beforeVersion?: string;
  readonly afterVersion?: string;
}

export interface EvolutionCommit {
  readonly sha: string;
  readonly message: string;
  readonly description: string;
  readonly summary: string | null;
  readonly summaryKind: "AI" | "DETERMINISTIC" | "UNAVAILABLE";
  readonly authorName: string;
  readonly authorLogin: string | null;
  readonly committedAt: string;
  readonly branch: string;
  readonly parentShas?: readonly string[];
  readonly tag: string | null;
  readonly files: readonly EvolutionCommitFile[];
  readonly modules: readonly EvolutionModule[];
  readonly additions: number;
  readonly deletions: number;
  readonly filesChangedCount: number;
  readonly dependencies: readonly EvolutionDependencyChange[];
  readonly dependencyStatus: "CHECKED" | "UNAVAILABLE";
  readonly symbolStatus: "CHECKED" | "UNAVAILABLE";
  readonly symbols: readonly EvolutionSymbol[];
  readonly diff: EvolutionDiff | null;
  readonly impacts: readonly EvolutionInvestigationImpact[];
}

export interface EvolutionOverviewStats {
  readonly commits: number;
  readonly filesChanged: number;
  readonly modulesAffected: number;
  readonly dependencyChanges: number;
}

export interface EvolutionPageData {
  readonly repository: {
    readonly id: string;
    readonly workspaceId: string;
    readonly fullName: string;
    readonly workspaceSlug: string;
    readonly branch: string;
    readonly headSha: string;
    readonly indexedSha: string | null;
    readonly url: string;
  };
  readonly stats: EvolutionOverviewStats;
  readonly commits: readonly EvolutionCommit[];
  readonly selectedSha: string | null;
  readonly totalCommits: number;
  readonly hasNextPage: boolean;
  readonly moduleOptions: readonly EvolutionModule[];
  readonly availableTags: readonly string[];
  readonly syncState: "READY" | "NOT_SYNCED" | "NOT_INDEXED" | "ACCESS_REVOKED";
  readonly referenceTime: string;
  readonly nextCursor?: string | null;
}
