import type { GraphEdgeType, GraphNodeKind } from "@/generated/prisma/enums";
import type { ExtractedGitMetadata } from "@/lib/git/git-metadata-service";
import type {
  SkippedSourceFile,
  SourceDiscoveryTruncationReason,
} from "@/lib/parsing/source-discovery-service";

export type EdgeConfidence = "confirmed" | "inferred" | "possible";
export type LegacyEdgeConfidence = EdgeConfidence | "verified";
export type ResolutionStatus = "resolved" | "unresolved";

export interface GraphEvidenceSite {
  readonly filePath: string;
  readonly line: number | null;
  readonly confidence?: EdgeConfidence;
  readonly resolutionStatus?: ResolutionStatus;
}

export interface GraphEdgeMetadata extends Record<string, unknown> {
  readonly confidence?: LegacyEdgeConfidence;
  readonly resolutionStatus?: ResolutionStatus;
  readonly sourceFilePath?: string | null;
  readonly sourceLine?: number | null;
  readonly evidenceSites?: readonly GraphEvidenceSite[];
  readonly evidenceTruncated?: boolean;
}

export function normalizeEdgeConfidence(
  raw: unknown,
  fallback: EdgeConfidence = "confirmed",
  resolutionStatus?: ResolutionStatus,
): EdgeConfidence {
  if (raw === "confirmed" || raw === "inferred" || raw === "possible") {
    return raw;
  }
  if (raw === "verified") {
    return resolutionStatus === "unresolved" ? "possible" : "confirmed";
  }
  return fallback;
}

export interface ParsedGraphNode {
  readonly externalKey: string;
  readonly kind: GraphNodeKind;
  readonly name: string;
  readonly qualifiedName: string;
  readonly filePath: string;
  readonly language: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly startColumn: number | null;
  readonly endColumn: number | null;
  readonly signature: string | null;
  readonly contentHash: string | null;
  readonly metadata: Record<string, unknown> | null;
}

export interface ParsedGraphEdge {
  readonly sourceExternalKey: string;
  readonly targetExternalKey: string;
  readonly type: GraphEdgeType;
  readonly metadata: Record<string, unknown> | null;
}

export interface ParsedFileDiagnostic {
  readonly filePath: string;
  readonly message: string;
}

export interface NormalizedParsedGraph {
  readonly nodes: readonly ParsedGraphNode[];
  readonly edges: readonly ParsedGraphEdge[];
  readonly stats: {
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly deduplicatedNodeCount: number;
    readonly deduplicatedEdgeCount: number;
    readonly droppedDanglingEdgeCount: number;
  };
}

export interface IndexedSearchFileInput {
  readonly filePath: string;
  readonly language: string;
  readonly lineCount: number;
  readonly byteSize: number;
  readonly contentHash: string;
  readonly content: string;
}

export interface ParsedRepositorySnapshot {
  readonly metadata: ExtractedGitMetadata;
  readonly discoveredFileCount: number;
  readonly skippedFiles: readonly SkippedSourceFile[];
  readonly skippedFileCount?: number;
  readonly skippedFilesOmittedCount?: number;
  readonly truncated: boolean;
  readonly truncationReason?: SourceDiscoveryTruncationReason | null;
  readonly diagnostics: readonly ParsedFileDiagnostic[];
  readonly diagnosticCount?: number;
  readonly diagnosticsOmittedCount?: number;
  readonly graph: NormalizedParsedGraph;
  readonly searchFiles?: readonly IndexedSearchFileInput[];
}
