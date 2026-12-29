import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { isAiExcludedFile } from "@/lib/indexing/file-exclusions";
import {
  rankSourceWindows,
  type InvestigationQuery,
  type RetrievalDecision,
  type SourceWindow,
} from "@/lib/investigations/retrieval";
import type { InvestigationRelationship } from "@/lib/investigations/types";

export interface RetrievedRelationship extends InvestigationRelationship {
  readonly filePath: string;
  readonly line: number;
  readonly targetFilePath?: string;
}

function confirmedSites(metadata: unknown): Array<{ filePath: string; line: number }> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const value = metadata as Record<string, unknown>;
  const confirmed = (confidence: unknown, status: unknown) =>
    (confidence === "confirmed" || confidence === "verified") && status !== "unresolved";
  if (Array.isArray(value.evidenceSites) && value.evidenceSites.length) {
    return value.evidenceSites.flatMap((raw: unknown) => {
      if (!raw || typeof raw !== "object") return [];
      const site = raw as Record<string, unknown>;
      if (typeof site.filePath !== "string" || !Number.isSafeInteger(site.line)
        || !confirmed(site.confidence ?? value.confidence, site.resolutionStatus ?? value.resolutionStatus)) return [];
      return [{ filePath: site.filePath, line: site.line as number }].filter((item) => item.line > 0);
    });
  }
  if (typeof value.sourceFilePath !== "string" || !Number.isSafeInteger(value.sourceLine)
    || !confirmed(value.confidence, value.resolutionStatus)) return [];
  return [{ filePath: value.sourceFilePath, line: value.sourceLine as number }].filter((site) => site.line > 0);
}

export async function retrieveInvestigationSources(input: {
  db: Prisma.TransactionClient;
  repositoryId: string;
  revisionId: string;
  commitSha: string;
  terms: readonly string[];
  preferredPaths: readonly string[];
  scope: string | null;
  exclusionPatterns: readonly string[];
  skipBuiltIns: boolean;
  query?: InvestigationQuery;
}): Promise<{ windows: SourceWindow[]; relationships: RetrievedRelationship[];
  diagnostics?: { candidateCount: number; decisions: RetrievalDecision[] } }> {
  const { db, repositoryId, commitSha, terms } = input;
  const searchTerms = input.query?.searchTerms ?? terms;
  const repository = await db.repository.findUnique({
    where: { id: repositoryId },
    select: { currentRevisionId: true, contentCommitSha: true, currentRevision: { select: { commitSha: true } } },
  });
  const graphCurrent = repository?.currentRevisionId === input.revisionId
    && (repository.contentCommitSha ?? repository.currentRevision?.commitSha) === commitSha;
  const nodes = graphCurrent && terms.length ? await db.graphNode.findMany({
    where: {
      repositoryId,
      kind: { notIn: ["FILE", "MODULE"] },
      OR: searchTerms.flatMap((term) => [
        { name: { contains: term, mode: "insensitive" as const } },
        { filePath: { contains: term, mode: "insensitive" as const } },
      ]),
      ...(input.scope ? { filePath: { contains: input.scope, mode: "insensitive" as const } } : {}),
    },
    select: { id: true, name: true, filePath: true, startLine: true, endLine: true },
    orderBy: [{ filePath: "asc" }, { startLine: "asc" }],
    take: 100,
  }) : [];

  const edges = nodes.length ? await db.graphEdge.findMany({
    where: {
      repositoryId,
      type: { in: ["IMPORTS", "CALLS", "EXTENDS", "IMPLEMENTS", "DEPENDS_ON", "REFERENCES"] },
      OR: [
        { sourceNodeId: { in: nodes.map((node) => node.id) } },
        { targetNodeId: { in: nodes.map((node) => node.id) } },
      ],
    },
    select: {
      type: true, metadata: true,
      sourceNode: { select: { qualifiedName: true, filePath: true, startLine: true } },
      targetNode: { select: { qualifiedName: true, filePath: true } },
    },
    orderBy: { id: "asc" },
    take: 150,
  }) : [];
  const relationships = edges.flatMap((edge) => confirmedSites(edge.metadata).map((site) => ({
    source: edge.sourceNode.qualifiedName, target: edge.targetNode.qualifiedName,
    type: edge.type, targetFilePath: edge.targetNode.filePath, ...site,
  })));
  const paths = [...new Set([
    ...nodes.map((node) => node.filePath),
    ...edges.flatMap((edge) => [edge.sourceNode.filePath, edge.targetNode.filePath]),
    ...input.preferredPaths,
  ])];
  if (!terms.length && !paths.length) return { windows: [], relationships: [] };

  // Fetch graph-selected files separately so a broad text search cannot displace them.
  const selection = { filePath: true, commitSha: true, content: true, byteSize: true } as const;
  const intentPaths = [
    ...(input.query?.configuration ? ["config", "settings", "setup", "env"] : []),
    ...(input.query?.dependency ? ["package.json", "pyproject.toml", "requirements", "cargo.toml", "go.mod", "gemfile", "pom.xml", "build.gradle"] : []),
    ...(input.query?.startup ? ["package.json", "server", "main", "index", "app", "bootstrap", "instrumentation"] : []),
    ...(input.query?.authentication ? ["auth", "session", "login", "middleware", "proxy"] : []),
    ...(input.query?.database ? ["prisma", "db", "database", "schema"] : []),
  ];
  const [graphFiles, textFiles, intentFiles] = await Promise.all([
    paths.length ? db.repositoryFile.findMany({
      where: { repositoryId, commitSha, filePath: { in: paths } }, select: selection,
    }) : [],
    searchTerms.length ? db.repositoryFile.findMany({
      where: {
        repositoryId, commitSha,
        ...(input.scope ? { filePath: { contains: input.scope, mode: "insensitive" as const } } : {}),
        OR: searchTerms.flatMap((term) => [
          { filePath: { contains: term, mode: "insensitive" as const } },
          { content: { contains: term, mode: "insensitive" as const } },
        ]),
      },
      select: selection, orderBy: { filePath: "asc" }, take: 400,
    }) : [],
    intentPaths.length ? db.repositoryFile.findMany({
      where: {
        repositoryId, commitSha,
        ...(input.scope ? { filePath: { contains: input.scope, mode: "insensitive" as const } } : {}),
        OR: intentPaths.map((term) => ({ filePath: { contains: term, mode: "insensitive" as const } })),
      },
      select: selection, orderBy: { filePath: "asc" }, take: 100,
    }) : [],
  ]);
  const files = [...new Map([...graphFiles, ...textFiles, ...intentFiles].map((file) => [file.filePath, file])).values()]
    .filter((file) => !input.scope || file.filePath.toLowerCase().includes(input.scope.toLowerCase()));
  const eligible = files.filter((file) => !isAiExcludedFile(
    file.filePath, file.byteSize, [...input.exclusionPatterns], input.skipBuiltIns,
  ));
  const anchors = [...nodes, ...relationships.map((edge) => ({
    filePath: edge.filePath, name: edge.source, startLine: edge.line, endLine: edge.line,
  }))];
  const { windows, decisions } = rankSourceWindows(eligible, terms, anchors, input.preferredPaths, input.query);
  const available: RetrievedRelationship[] = relationships.filter((edge) =>
    windows.some((window) => window.filePath === edge.filePath
      && window.startLine <= edge.line && window.endLine >= edge.line)
    && windows.some((window) => window.filePath === edge.targetFilePath),
  );
  return { windows, relationships: available, diagnostics: { candidateCount: eligible.length, decisions } };
}

export function matchesRetrievedRelationship(
  candidate: InvestigationRelationship,
  filePath: string,
  startLine: number,
  endLine: number,
  relationships: readonly RetrievedRelationship[],
): boolean {
  return relationships.some((edge) => edge.source === candidate.source
    && edge.target === candidate.target && edge.type === candidate.type
    && edge.filePath === filePath && edge.line >= startLine && edge.line <= endLine);
}
