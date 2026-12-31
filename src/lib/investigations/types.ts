export type InvestigationRunStatus =
  | "QUEUED"
  | "RETRIEVING"
  | "REASONING"
  | "VERIFYING"
  | "ANSWERED"
  | "FAILED"
  | "CANCELLED";

export type CitationVerificationStatus = "RESOLVED" | "INFERRED" | "DROPPED";

export interface InvestigationRelationship {
  readonly source: string;
  readonly target: string;
  readonly type: string;
}

export interface InvestigationCitationView {
  readonly index: number;
  readonly repositoryName?: string;
  readonly evidenceType?: "SOURCE" | "RELATIONSHIP";
  readonly relationship?: InvestigationRelationship | null;
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly commitSha: string | null;
  readonly symbol: string | null;
  readonly snippet: string;
  readonly verificationStatus: CitationVerificationStatus;
  readonly contentHash: string | null;
  readonly changed?: boolean;
}

export interface InvestigationStepView {
  readonly id: string;
  readonly phase: string;
  readonly order: number;
  readonly heading: string;
  readonly description: string;
  readonly citationIndices: readonly number[];
  readonly resolved: boolean;
}

export interface InvestigationMarkerView {
  readonly id: string;
  readonly kind: "inferred" | "not_found";
  readonly title: string;
  readonly body: string;
  readonly searches: readonly string[];
  readonly citationIndices?: readonly number[];
}

export interface InvestigationShortAnswerSegment {
  readonly text: string;
  readonly basis?: "SOURCE" | "RELATIONSHIP";
  readonly citationIndex?: number;
}

export interface InvestigationReportView {
  readonly id: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly repo: string;
  readonly branch: string;
  readonly commit: string | null;
  readonly question: string;
  readonly scope: string | null;
  readonly parentId: string | null;
  readonly status: InvestigationRunStatus;
  readonly stage: string;
  readonly retrievedFileCount: number;
  readonly retrievedLineCount: number;
  readonly modelProvider: string | null;
  readonly modelName: string | null;
  readonly errorMessage: string | null;
  readonly evidenceChanged: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly shortAnswer: readonly InvestigationShortAnswerSegment[];
  readonly steps: readonly InvestigationStepView[];
  readonly markers: readonly InvestigationMarkerView[];
  readonly citations: readonly InvestigationCitationView[];
  readonly suggestedFollowUps: readonly string[];
  readonly searchesRun: readonly string[];
}

export interface InvestigationHistoryItem {
  readonly id: string;
  readonly workspaceId?: string;
  readonly repositoryId?: string;
  readonly parentId: string | null;
  readonly question: string;
  readonly creatorLabel?: string;
  readonly repo: string;
  readonly branch: string;
  readonly commit: string | null;
  readonly status: InvestigationRunStatus;
  readonly evidenceChanged: boolean;
  readonly evidenceCount: number;
  readonly updatedAt: string;
}

export interface InvestigationSseEvent {
  readonly type: "progress" | "complete" | "failed" | "cancelled";
  readonly status: InvestigationRunStatus;
  readonly stage: string;
  readonly retrievedFileCount: number;
  readonly retrievedLineCount: number;
  readonly errorMessage?: string | null;
}
