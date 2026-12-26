import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getGitHubBranchHead } from "@/lib/integrations/github-client";
import { ServiceError } from "@/lib/services/errors";
import { getGitHubAccessTokenForUser } from "@/lib/services/github-integration-service";
import {
  canUserReadRepository,
  filterReadableRepositoriesForUser,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";
import type { RE2JS } from "re2js";
import {
  compileRe2Regex,
  DEFAULT_MAX_LINE_MATCHES,
  findRe2MatchRanges,
  MAX_REGEX_LENGTH,
} from "@/lib/search/safe-regex";
import type {
  CodeSearchResponse,
  FilePreviewResponse,
  MatchRange,
  PartialIndexingRepo,
  SearchFacetsResponse,
  SearchMatchItem,
  SearchResultGroup,
  SymbolReferencesResponse,
} from "@/lib/search/types";

export { MAX_REGEX_LENGTH };

export function compileSafeRegex(pattern: string, caseSensitive: boolean): RE2JS {
  try {
    return compileRe2Regex(pattern, caseSensitive);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid regular expression.";
    throw new ServiceError("BAD_REQUEST", 400, message);
  }
}

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const MAX_SNIPPET_LENGTH = 140;
const PREVIEW_WINDOW_RADIUS = 60;
const MAX_QUERY_LENGTH = 300;
const PAGE_LIMIT_DEFAULT = 20;
const FILE_BATCH_SIZE = 200;
const MAX_CANDIDATE_FILES = 5000;
const MAX_SCANNED_BYTES = 40 * 1024 * 1024;
const MAX_SNIPPETS_PER_FILE = 25;
const MAX_SYMBOL_CANDIDATES = 5000;
const MAX_REFERENCE_FILES = 2000;

function normalizeBranchInput(val: string | readonly string[] | undefined): string[] {
  if (!val) return [];
  const raw = typeof val === "string" ? [val] : val;
  return raw.map((b) => b.trim()).filter(Boolean);
}

export const searchQuerySchema = z.object({
  q: z.string().max(MAX_QUERY_LENGTH).default(""),
  scope: z.enum(["all", "code", "symbols", "files"]).default("all"),
  workspaceId: z.string().trim().min(1).optional(),
  repo: z.array(z.string().trim().min(1)).default([]),
  lang: z.array(z.string().trim().min(1)).default([]),
  path: z.string().trim().max(260).default(""),
  branch: z
    .union([z.string().trim().max(120), z.array(z.string().trim().min(1).max(120))])
    .optional()
    .transform((val) => normalizeBranchInput(val)),
  caseSensitive: z.boolean().default(false),
  regex: z.boolean().default(false),
  cursor: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(PAGE_LIMIT_DEFAULT),
});

export const filePreviewQuerySchema = z.object({
  repo: z.string().trim().min(1),
  path: z.string().trim().min(1),
  ref: z.string().trim().optional(),
  line: z.coerce.number().int().min(1).default(1),
  q: z.string().max(MAX_QUERY_LENGTH).optional(),
  caseSensitive: z.boolean().default(false),
  regex: z.boolean().default(false),
});

export const symbolReferencesQuerySchema = z.object({
  repo: z.string().trim().min(1),
  symbol: z.string().trim().min(1).max(200),
  filePath: z.string().trim().min(1).optional(),
  ref: z.string().trim().optional(),
});

export interface ParsedSearchTokens {
  readonly term: string;
  readonly repos: string[];
  readonly langs: string[];
  readonly path: string;
  readonly branch: string;
  readonly branches: string[];
}

export function parseSearchInput(
  rawQuery: string,
  explicit: {
    repos: readonly string[];
    langs: readonly string[];
    path: string;
    branch: string | readonly string[];
  },
): ParsedSearchTokens {
  const repos = new Set(explicit.repos.map((r) => r.toLowerCase()));
  const langs = new Set(explicit.langs.map((l) => l.toLowerCase()));
  const branches = new Set(normalizeBranchInput(explicit.branch).map((b) => b.toLowerCase()));
  let pathFilter = explicit.path;
  const remainingTerms: string[] = [];

  for (const token of rawQuery.trim().split(/\s+/)) {
    if (!token) continue;
    const lower = token.toLowerCase();
    if (lower.startsWith("repo:") && token.length > 5) {
      repos.add(token.slice(5).toLowerCase());
    } else if (lower.startsWith("lang:") && token.length > 5) {
      langs.add(token.slice(5).toLowerCase());
    } else if (lower.startsWith("path:") && token.length > 5) {
      pathFilter = token.slice(5);
    } else if (lower.startsWith("branch:") && token.length > 7) {
      branches.add(token.slice(7).toLowerCase());
    } else {
      remainingTerms.push(token);
    }
  }

  const branchList = [...branches];
  return {
    term: remainingTerms.join(" "),
    repos: [...repos],
    langs: [...langs],
    path: pathFilter,
    branch: branchList[0] ?? "",
    branches: branchList,
  };
}

function findLineMatchRanges(
  line: string,
  term: string,
  caseSensitive: boolean,
  compiledRegex: RE2JS | null,
): MatchRange[] {
  if (!term) return [];
  if (compiledRegex) {
    return findRe2MatchRanges(line, compiledRegex, DEFAULT_MAX_LINE_MATCHES);
  }

  const ranges: MatchRange[] = [];
  const haystack = caseSensitive ? line : line.toLowerCase();
  const needle = caseSensitive ? term : term.toLowerCase();
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    ranges.push([idx, idx + needle.length]);
    idx += needle.length;
    if (ranges.length >= DEFAULT_MAX_LINE_MATCHES) break;
  }
  return ranges;
}

/**
 * Trims a code line to a bounded window around the first match so the match
 * stays visible even when truncated.
 */
export function buildTrimmedSnippet(
  line: string,
  ranges: readonly MatchRange[],
): { snippet: string; ranges: MatchRange[] } {
  const trimmedLeft = line.length - line.trimStart().length;
  const cleanLine = line.slice(trimmedLeft);
  const adjustedRanges: MatchRange[] = ranges
    .map(([s, e]): MatchRange => [Math.max(0, s - trimmedLeft), Math.max(0, e - trimmedLeft)])
    .filter(([s, e]) => e > s);

  if (cleanLine.length <= MAX_SNIPPET_LENGTH) {
    return { snippet: cleanLine, ranges: adjustedRanges };
  }

  const firstStart = adjustedRanges[0]?.[0] ?? 0;
  const windowStart = Math.max(0, firstStart - 32);
  const windowEnd = Math.min(cleanLine.length, windowStart + MAX_SNIPPET_LENGTH);
  const prefix = windowStart > 0 ? "…" : "";
  const suffix = windowEnd < cleanLine.length ? "…" : "";
  const slice = `${prefix}${cleanLine.slice(windowStart, windowEnd)}${suffix}`;
  const shift = prefix.length - windowStart;

  return {
    snippet: slice,
    ranges: adjustedRanges
      .map(([s, e]): MatchRange => [s + shift, e + shift])
      .filter(([s, e]) => s >= 0 && e <= slice.length && e > s),
  };
}

function formatStaleAge(headCommittedAt: string | null): string | null {
  if (!headCommittedAt) return null;
  const elapsed = Date.now() - new Date(headCommittedAt).getTime();
  if (Number.isNaN(elapsed) || elapsed < STALE_THRESHOLD_MS) return null;
  const days = Math.floor(elapsed / (24 * 60 * 60 * 1000));
  if (days >= 1) return `Index ${days}d old`;
  const hours = Math.floor(elapsed / (60 * 60 * 1000));
  return `Index ${hours}h old`;
}

export interface CodeSearchServiceDeps extends RepositoryAccessDeps {
  readonly db?: typeof prisma;
  readonly maxCandidateFiles?: number;
  readonly maxScannedBytes?: number;
  readonly maxSymbolCandidates?: number;
  readonly maxReferenceFiles?: number;
  readonly fileBatchSize?: number;
}

async function loadReadableUserRepositories(
  actorUserId: string,
  workspaceId?: string,
  deps: CodeSearchServiceDeps = {},
) {
  const db = deps.db ?? prisma;
  const workspaces = await listWorkspacesForUser(actorUserId, db);
  const scopedWorkspaces = workspaceId
    ? workspaces.filter((w) => w.id === workspaceId)
    : workspaces;

  if (!scopedWorkspaces.length) {
    return { repositories: [], githubAccessRevoked: false };
  }

  const rows = await db.repository.findMany({
    where: {
      workspaceId: { in: scopedWorkspaces.map((w) => w.id) },
    },
    include: {
      currentRevision: {
        select: {
          commitSha: true,
          branch: true,
          indexedAt: true,
        },
      },
    },
    orderBy: { updatedAt: "desc" },
  });

  const { repositories, githubAccessRevoked } = await filterReadableRepositoriesForUser(
    actorUserId,
    rows,
    deps,
  );

  return { repositories, githubAccessRevoked };
}

export async function searchCodeForUser(
  actorUserId: string,
  rawParams: unknown,
  deps: CodeSearchServiceDeps = {},
): Promise<CodeSearchResponse & { githubAccessRevoked?: boolean }> {
  const startedAt = Date.now();
  const params = searchQuerySchema.parse(rawParams);
  const parsed = parseSearchInput(params.q, {
    repos: params.repo,
    langs: params.lang,
    path: params.path,
    branch: params.branch,
  });

  const compiledRegex =
    params.regex && parsed.term
      ? compileSafeRegex(parsed.term, params.caseSensitive)
      : null;

  const db = deps.db ?? prisma;
  const { repositories, githubAccessRevoked } = await loadReadableUserRepositories(
    actorUserId,
    params.workspaceId,
    deps,
  );

  if (githubAccessRevoked && repositories.length === 0) {
    throw new ServiceError(
      "UNAUTHORIZED",
      401,
      "GitHub access revoked, reconnect",
    );
  }

  const filteredRepos = repositories.filter((repo) => {
    if (parsed.repos.length > 0 && !parsed.repos.includes(repo.fullName.toLowerCase())) {
      return false;
    }
    if (
      parsed.branches.length > 0 &&
      !parsed.branches.includes((repo.currentRevision?.branch ?? repo.defaultBranch).toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const partialRepos: PartialIndexingRepo[] = [];
  for (const repo of filteredRepos) {
    const graphOutOfSync =
      Boolean(repo.currentRevision?.commitSha) &&
      Boolean(repo.contentCommitSha) &&
      repo.currentRevision?.commitSha !== repo.contentCommitSha;
    if (repo.indexingStatus === "INDEXING" || repo.indexingStatus === "PENDING") {
      partialRepos.push({
        repositoryId: repo.id,
        repo: repo.fullName,
        status: repo.indexingStatus,
      });
    } else if (repo.indexingStatus === "FAILED") {
      partialRepos.push({
        repositoryId: repo.id,
        repo: repo.fullName,
        status: "FAILED",
      });
    } else if (!repo.contentIndexedAt || graphOutOfSync) {
      partialRepos.push({
        repositoryId: repo.id,
        repo: repo.fullName,
        status: "NEEDS_REFRESH",
      });
    }
  }

  const searchableRepoIds = filteredRepos
    .filter((r) => Boolean(r.contentIndexedAt))
    .map((r) => r.id);

  if (!searchableRepoIds.length || (!parsed.term && !parsed.path && !parsed.langs.length)) {
    return {
      query: params.q,
      tookMs: Date.now() - startedAt,
      totalMatches: 0,
      totalFiles: 0,
      truncated: false,
      partial: { repos: partialRepos },
      groups: [],
      nextCursor: null,
      githubAccessRevoked,
    };
  }

  const repoById = new Map(filteredRepos.map((r) => [r.id, r]));
  const graphConsistentRepoIds = filteredRepos
    .filter(
      (r) =>
        Boolean(r.contentIndexedAt) &&
        (!r.currentRevision?.commitSha ||
          !r.contentCommitSha ||
          r.currentRevision.commitSha === r.contentCommitSha),
    )
    .map((r) => r.id);

  let truncated = false;
  const maxCandidateFiles = deps.maxCandidateFiles ?? MAX_CANDIDATE_FILES;
  const maxScannedBytes = deps.maxScannedBytes ?? MAX_SCANNED_BYTES;
  const batchSize = deps.fileBatchSize ?? FILE_BATCH_SIZE;

  interface CandidateFileRow {
    id: string;
    repositoryId: string;
    commitSha: string;
    filePath: string;
    language: string;
    content: string;
  }

  async function loadCandidateFiles(where: Record<string, unknown>): Promise<CandidateFileRow[]> {
    const collected: CandidateFileRow[] = [];
    const seen = new Set<string>();
    let skip = 0;
    let totalBytes = 0;

    while (true) {
      const batch = (await db.repositoryFile.findMany({
        where: where as never,
        select: {
          id: true,
          repositoryId: true,
          commitSha: true,
          filePath: true,
          language: true,
          content: true,
        },
        orderBy: [{ repositoryId: "asc" }, { filePath: "asc" }],
        skip,
        take: batchSize,
      })) as CandidateFileRow[];

      if (batch.length === 0) {
        break;
      }

      let hitLimit = false;
      for (const row of batch) {
        const key = `${row.repositoryId}:${row.filePath}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const rowBytes = Buffer.byteLength(row.content, "utf8");
        if (collected.length >= maxCandidateFiles || totalBytes + rowBytes > maxScannedBytes) {
          truncated = true;
          hitLimit = true;
          break;
        }

        collected.push(row);
        totalBytes += rowBytes;
      }

      if (hitLimit || batch.length < batchSize) {
        break;
      }
      skip += batch.length;
    }

    return collected;
  }

  // Optional stale check via GitHub default branch head (cached 5 min)
  const staleByRepoId = new Map<string, string | null>();
  try {
    const getAccessToken = deps.getAccessToken ?? getGitHubAccessTokenForUser;
    const token = await getAccessToken(actorUserId);
    await Promise.all(
      filteredRepos
        .filter((r) => Boolean(r.contentCommitSha))
        .map(async (repo) => {
          const branch = repo.currentRevision?.branch ?? repo.defaultBranch;
          const head = await getGitHubBranchHead(token, repo.owner, repo.name, branch);
          if (head && head.commitSha !== repo.contentCommitSha) {
            staleByRepoId.set(repo.id, formatStaleAge(head.committedAt));
          } else {
            staleByRepoId.set(repo.id, null);
          }
        }),
    );
  } catch {
    // Omit stale badge if remote head cannot be checked
  }

  interface ScoredGroup {
    score: number;
    totalFileMatches: number;
    group: SearchResultGroup;
  }

  const scoredGroups: ScoredGroup[] = [];

  if (params.scope === "symbols") {
    // Symbols scope: query GraphNode definitions directly for revision-consistent repositories
    const maxSymbolCandidates = deps.maxSymbolCandidates ?? MAX_SYMBOL_CANDIDATES;
    const symbolNodes: Array<{
      repositoryId: string;
      filePath: string;
      name: string;
      startLine: number | null;
      language: string;
    }> = [];
    const seenSymKeys = new Set<string>();
    let symSkip = 0;

    if (graphConsistentRepoIds.length > 0) {
      while (true) {
        const batch = await db.graphNode.findMany({
          where: {
            repositoryId: { in: graphConsistentRepoIds },
            kind: { notIn: ["FILE", "MODULE"] },
            ...(parsed.path ? { filePath: { contains: parsed.path, mode: "insensitive" } } : {}),
            ...(parsed.langs.length
              ? {
                  OR: parsed.langs.map((l) => ({
                    language: { equals: l, mode: "insensitive" },
                  })),
                }
              : {}),
            ...(parsed.term && !params.regex
              ? {
                  name: {
                    contains: parsed.term,
                    mode: params.caseSensitive ? "default" : "insensitive",
                  },
                }
              : {}),
          },
          select: {
            repositoryId: true,
            filePath: true,
            name: true,
            startLine: true,
            language: true,
          },
          orderBy: [{ repositoryId: "asc" }, { filePath: "asc" }, { startLine: "asc" }],
          skip: symSkip,
          take: batchSize,
        });

        if (batch.length === 0) break;

        let hitSymLimit = false;
        for (const node of batch) {
          const symKey = `${node.repositoryId}:${node.filePath}:${node.startLine ?? 0}:${node.name}`;
          if (seenSymKeys.has(symKey)) continue;
          seenSymKeys.add(symKey);

          if (parsed.term && compiledRegex && !compiledRegex.test(node.name)) {
            continue;
          }
          if (symbolNodes.length >= maxSymbolCandidates) {
            truncated = true;
            hitSymLimit = true;
            break;
          }
          symbolNodes.push(node);
        }
        if (hitSymLimit || batch.length < batchSize) break;
        symSkip += batch.length;
      }
    }

    const symByFileKey = new Map<string, typeof symbolNodes>();
    for (const node of symbolNodes) {
      const key = `${node.repositoryId}:${node.filePath}`;
      const list = symByFileKey.get(key) ?? [];
      list.push(node);
      symByFileKey.set(key, list);
    }

    const uniqueFilePaths = [...new Set(symbolNodes.map((n) => n.filePath))];
    const filesForSymbols =
      uniqueFilePaths.length > 0
        ? await loadCandidateFiles({
            repositoryId: { in: graphConsistentRepoIds },
            filePath: { in: uniqueFilePaths },
          })
        : [];
    const fileMap = new Map(filesForSymbols.map((f) => [`${f.repositoryId}:${f.filePath}`, f]));

    for (const [fileKey, nodesInFile] of symByFileKey.entries()) {
      const file = fileMap.get(fileKey);
      const repo = file ? repoById.get(file.repositoryId) : undefined;
      if (!file || !repo) continue;

      const lines = file.content.split(/\r?\n/);
      const seenLines = new Set<number>();
      const matches: SearchMatchItem[] = [];
      let totalFileMatches = 0;

      for (const node of nodesInFile) {
        const lineNum = node.startLine ?? 1;
        if (seenLines.has(lineNum)) continue;
        seenLines.add(lineNum);
        totalFileMatches += 1;
        if (matches.length >= MAX_SNIPPETS_PER_FILE) continue;

        const lineText = lines[lineNum - 1] ?? node.name;
        const rawRanges = parsed.term
          ? findLineMatchRanges(lineText, parsed.term, params.caseSensitive, compiledRegex)
          : [];
        const trimmed = buildTrimmedSnippet(lineText, rawRanges);
        matches.push({
          line: lineNum,
          isDefinition: true,
          snippet: trimmed.snippet,
          ranges: trimmed.ranges,
        });
      }

      if (!matches.length) continue;

      const hasExactSymbol = Boolean(
        parsed.term &&
          nodesInFile.some((n) =>
            params.caseSensitive
              ? n.name === parsed.term
              : n.name.toLowerCase() === parsed.term.toLowerCase(),
          ),
      );
      const score = 1000 + (hasExactSymbol ? 500 : 0) + totalFileMatches;
      scoredGroups.push({
        score,
        totalFileMatches,
        group: {
          repositoryId: repo.id,
          workspaceId: repo.workspaceId,
          repo: repo.fullName,
          branch: repo.currentRevision?.branch ?? repo.defaultBranch,
          path: file.filePath,
          language: file.language,
          commit: file.commitSha ?? repo.contentCommitSha ?? repo.currentRevision?.commitSha ?? null,
          indexedAt: repo.contentIndexedAt?.toISOString() ?? null,
          stale: staleByRepoId.get(repo.id) ?? null,
          matchCount: totalFileMatches,
          matches,
        },
      });
    }
  } else {
    // all / code / files scopes
    const fileWhere: Record<string, unknown> = {
      repositoryId: { in: searchableRepoIds },
      ...(parsed.path ? { filePath: { contains: parsed.path, mode: "insensitive" } } : {}),
      ...(parsed.langs.length
        ? {
            OR: parsed.langs.map((l) => ({
              language: { equals: l, mode: "insensitive" },
            })),
          }
        : {}),
      ...(parsed.term && params.scope === "all" && !params.regex
        ? {
            OR: [
              {
                content: {
                  contains: parsed.term,
                  mode: params.caseSensitive ? "default" : "insensitive",
                },
              },
              {
                filePath: {
                  contains: parsed.term,
                  mode: params.caseSensitive ? "default" : "insensitive",
                },
              },
            ],
          }
        : parsed.term && params.scope === "code" && !params.regex
          ? {
              content: {
                contains: parsed.term,
                mode: params.caseSensitive ? "default" : "insensitive",
              },
            }
          : parsed.term && params.scope === "files" && !params.regex
            ? {
                filePath: {
                  contains: parsed.term,
                  mode: params.caseSensitive ? "default" : "insensitive",
                },
              }
            : {}),
    };

    const files = await loadCandidateFiles(fileWhere);

    // Load symbol definitions only for the candidate files in revision-consistent repos
    const defsByFile = new Map<string, Set<number>>();
    const exactSymbolFiles = new Set<string>();
    if (parsed.term && params.scope !== "files" && graphConsistentRepoIds.length > 0 && files.length > 0) {
      const consistentSet = new Set(graphConsistentRepoIds);
      const candidatePaths = [...new Set(files.filter((f) => consistentSet.has(f.repositoryId)).map((f) => f.filePath))];
      for (let i = 0; i < candidatePaths.length; i += FILE_BATCH_SIZE) {
        const pathChunk = candidatePaths.slice(i, i + FILE_BATCH_SIZE);
        const symbolNodes = await db.graphNode.findMany({
          where: {
            repositoryId: { in: graphConsistentRepoIds },
            filePath: { in: pathChunk },
            kind: { notIn: ["FILE", "MODULE"] },
          },
          select: {
            repositoryId: true,
            filePath: true,
            name: true,
            startLine: true,
          },
          orderBy: [{ repositoryId: "asc" }, { filePath: "asc" }, { startLine: "asc" }],
        });

        for (const node of symbolNodes) {
          const key = `${node.repositoryId}:${node.filePath}`;
          if (node.startLine) {
            const set = defsByFile.get(key) ?? new Set<number>();
            set.add(node.startLine);
            defsByFile.set(key, set);
          }
          if (
            params.caseSensitive
              ? node.name === parsed.term
              : node.name.toLowerCase() === parsed.term.toLowerCase()
          ) {
            exactSymbolFiles.add(key);
          }
        }
      }
    }

    for (const file of files) {
      const repo = repoById.get(file.repositoryId);
      if (!repo) continue;

      const fileKey = `${file.repositoryId}:${file.filePath}`;
      const defLines = defsByFile.get(fileKey) ?? new Set<number>();
      const matches: SearchMatchItem[] = [];
      let totalFileMatches = 0;

      if (params.scope === "files") {
        const ranges = parsed.term
          ? findLineMatchRanges(file.filePath, parsed.term, params.caseSensitive, compiledRegex)
          : [];
        if (!parsed.term || ranges.length > 0) {
          totalFileMatches = 1;
          matches.push({
            line: 1,
            isDefinition: false,
            snippet: file.filePath,
            ranges,
          });
        }
      } else if (parsed.term) {
        const lines = file.content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const lineNum = i + 1;
          const lineText = lines[i] ?? "";
          const rawRanges = findLineMatchRanges(
            lineText,
            parsed.term,
            params.caseSensitive,
            compiledRegex,
          );
          if (rawRanges.length > 0) {
            totalFileMatches += 1;
            if (matches.length < MAX_SNIPPETS_PER_FILE) {
              const trimmed = buildTrimmedSnippet(lineText, rawRanges);
              matches.push({
                line: lineNum,
                isDefinition: defLines.has(lineNum),
                snippet: trimmed.snippet,
                ranges: trimmed.ranges,
              });
            }
          }
        }

        // In "all" scope, also include path matches if no content lines matched
        if (params.scope === "all" && matches.length === 0) {
          const pathRanges = findLineMatchRanges(
            file.filePath,
            parsed.term,
            params.caseSensitive,
            compiledRegex,
          );
          if (pathRanges.length > 0) {
            totalFileMatches = 1;
            matches.push({
              line: 1,
              isDefinition: false,
              snippet: file.filePath,
              ranges: pathRanges,
            });
          }
        }
      } else {
        // Filter-only query (e.g. path: or lang: without term)
        totalFileMatches = 1;
        matches.push({
          line: 1,
          isDefinition: false,
          snippet: file.filePath,
          ranges: [],
        });
      }

      if (!matches.length) continue;

      const hasDef = matches.some((m) => m.isDefinition);
      const hasExactSymbol = exactSymbolFiles.has(fileKey);
      const score = (hasDef ? 1000 : 0) + (hasExactSymbol ? 500 : 0) + totalFileMatches;

      scoredGroups.push({
        score,
        totalFileMatches,
        group: {
          repositoryId: repo.id,
          workspaceId: repo.workspaceId,
          repo: repo.fullName,
          branch: repo.currentRevision?.branch ?? repo.defaultBranch,
          path: file.filePath,
          language: file.language,
          commit: file.commitSha ?? repo.contentCommitSha ?? repo.currentRevision?.commitSha ?? null,
          indexedAt: repo.contentIndexedAt?.toISOString() ?? null,
          stale: staleByRepoId.get(repo.id) ?? null,
          matchCount: totalFileMatches,
          matches,
        },
      });
    }
  }

  scoredGroups.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return `${a.group.repo}:${a.group.path}`.localeCompare(`${b.group.repo}:${b.group.path}`);
  });

  const offset = params.cursor ? Math.max(0, Number.parseInt(params.cursor, 10) || 0) : 0;
  const pagedGroups = scoredGroups.slice(offset, offset + params.limit).map((s) => s.group);
  const nextCursor =
    offset + params.limit < scoredGroups.length ? String(offset + params.limit) : null;

  const totalMatches = scoredGroups.reduce((sum, item) => sum + item.totalFileMatches, 0);
  const tookMs = Date.now() - startedAt;

  // Log query metadata only (never log code or file contents)
  console.info(
    JSON.stringify({
      event: "code_search",
      scope: params.scope,
      queryLength: params.q.length,
      repoFilters: parsed.repos.length,
      langFilters: parsed.langs.length,
      branchFilters: parsed.branches.length,
      totalMatches,
      totalFiles: scoredGroups.length,
      truncated,
      tookMs,
    }),
  );

  return {
    query: params.q,
    tookMs,
    totalMatches,
    totalFiles: scoredGroups.length,
    truncated,
    partial: { repos: partialRepos },
    groups: pagedGroups,
    nextCursor,
    githubAccessRevoked,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function doesRequestedRefMatch(
  requestedRef: string,
  indexedCommitSha: string | null,
  repo: {
    defaultBranch: string;
    contentCommitSha: string | null;
    currentRevision: { commitSha: string; branch: string | null } | null;
  },
): boolean {
  const target = requestedRef.trim().toLowerCase();
  if (!target) return true;

  if (indexedCommitSha) {
    const shaLower = indexedCommitSha.toLowerCase();
    if (shaLower === target || (target.length >= 7 && shaLower.startsWith(target))) {
      return true;
    }
  }

  const currentCommit = repo.currentRevision?.commitSha ?? null;
  const currentBranch = repo.currentRevision?.branch ?? null;
  if (
    currentBranch &&
    currentBranch.toLowerCase() === target &&
    (!currentCommit || !indexedCommitSha || currentCommit === indexedCommitSha)
  ) {
    return true;
  }

  if (
    repo.defaultBranch.toLowerCase() === target &&
    (!repo.contentCommitSha || !indexedCommitSha || repo.contentCommitSha === indexedCommitSha)
  ) {
    return true;
  }

  return false;
}

export async function getFilePreviewForUser(
  actorUserId: string,
  rawParams: unknown,
  deps: CodeSearchServiceDeps = {},
): Promise<FilePreviewResponse> {
  const params = filePreviewQuerySchema.parse(rawParams);
  const db = deps.db ?? prisma;
  const { repositories } = await loadReadableUserRepositories(actorUserId, undefined, deps);
  const repo = repositories.find(
    (r) => r.fullName.toLowerCase() === params.repo.toLowerCase() || r.id === params.repo,
  );

  if (!repo) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const access = await canUserReadRepository(actorUserId, repo, deps);
  if (!access.allowed) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const file = await db.repositoryFile.findUnique({
    where: {
      repositoryId_filePath: {
        repositoryId: repo.id,
        filePath: params.path,
      },
    },
    select: {
      filePath: true,
      language: true,
      commitSha: true,
      lineCount: true,
      content: true,
    },
  });

  if (!file) {
    throw new ServiceError("NOT_FOUND", 404, "File not found in index.");
  }

  if (params.ref && !doesRequestedRefMatch(params.ref, file.commitSha, repo)) {
    throw new ServiceError(
      "NOT_FOUND",
      404,
      "Requested revision is no longer available in the index.",
    );
  }

  const allLines = file.content.split(/\r?\n/);
  const startLine = Math.max(1, params.line - PREVIEW_WINDOW_RADIUS);
  const endLine = Math.min(allLines.length, params.line + PREVIEW_WINDOW_RADIUS);

  const lines = allLines.slice(startLine - 1, endLine).map((text, idx) => ({
    n: startLine + idx,
    text,
  }));

  const parsed = parseSearchInput(params.q ?? "", {
    repos: [],
    langs: [],
    path: "",
    branch: [],
  });
  const searchTerm = parsed.term;

  const compiledRegex =
    params.regex && searchTerm ? compileSafeRegex(searchTerm, params.caseSensitive) : null;
  const matchedLines = searchTerm
    ? lines
        .filter(
          (l) =>
            findLineMatchRanges(l.text, searchTerm, params.caseSensitive, compiledRegex).length >
            0,
        )
        .map((l) => l.n)
    : [params.line];

  const graphConsistent =
    !repo.currentRevision?.commitSha || repo.currentRevision.commitSha === file.commitSha;

  const symbolNodes = graphConsistent
    ? await db.graphNode.findMany({
        where: {
          repositoryId: repo.id,
          filePath: file.filePath,
          kind: { notIn: ["FILE", "MODULE"] },
        },
        select: {
          name: true,
          kind: true,
          startLine: true,
        },
        orderBy: { startLine: "asc" },
        take: 100,
      })
    : [];

  return {
    repositoryId: repo.id,
    repo: repo.fullName,
    path: file.filePath,
    branch: repo.currentRevision?.branch ?? repo.defaultBranch,
    commit: file.commitSha,
    language: file.language,
    totalLines: allLines.length,
    startLine,
    endLine,
    lines,
    matchedLines,
    symbols: symbolNodes
      .filter((s): s is typeof s & { startLine: number } => typeof s.startLine === "number")
      .map((s) => ({
        name: s.name,
        kind: s.kind,
        line: s.startLine,
      })),
  };
}

export async function getSymbolReferencesForUser(
  actorUserId: string,
  rawParams: unknown,
  deps: CodeSearchServiceDeps = {},
): Promise<SymbolReferencesResponse | null> {
  const params = symbolReferencesQuerySchema.parse(rawParams);
  const db = deps.db ?? prisma;
  const { repositories } = await loadReadableUserRepositories(actorUserId, undefined, deps);
  const repo = repositories.find(
    (r) => r.fullName.toLowerCase() === params.repo.toLowerCase() || r.id === params.repo,
  );

  if (!repo) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const access = await canUserReadRepository(actorUserId, repo, deps);
  if (!access.allowed) {
    throw new ServiceError("NOT_FOUND", 404, "Repository not found.");
  }

  const indexedCommit = repo.contentCommitSha ?? repo.currentRevision?.commitSha ?? null;
  if (params.ref && !doesRequestedRefMatch(params.ref, indexedCommit, repo)) {
    throw new ServiceError(
      "NOT_FOUND",
      404,
      "Requested revision is no longer available in the index.",
    );
  }

  if (
    repo.currentRevision?.commitSha &&
    repo.contentCommitSha &&
    repo.currentRevision.commitSha !== repo.contentCommitSha
  ) {
    throw new ServiceError(
      "CONFLICT",
      409,
      "Indexed symbol graph and file contents are from different revisions. Re-index to view references.",
    );
  }

  const defNode = await db.graphNode.findFirst({
    where: {
      repositoryId: repo.id,
      name: params.symbol,
      ...(params.filePath ? { filePath: params.filePath } : {}),
      kind: { notIn: ["FILE", "MODULE"] },
    },
    select: {
      id: true,
      kind: true,
      name: true,
      filePath: true,
      startLine: true,
    },
    orderBy: [{ filePath: "asc" }, { startLine: "asc" }],
  });

  if (!defNode) {
    return null;
  }

  // Collect verified reference locations from GraphEdge metadata if available
  const verifiedSitesByFile = new Map<string, Set<number>>();
  if (typeof db.graphEdge?.findMany === "function") {
    const incomingEdges = await db.graphEdge.findMany({
      where: {
        repositoryId: repo.id,
        targetNodeId: defNode.id,
        type: { in: ["CALLS", "REFERENCES", "IMPORTS", "EXPORTS"] },
      },
      select: {
        metadata: true,
        sourceNode: {
          select: {
            filePath: true,
            startLine: true,
          },
        },
      },
    });

    for (const edge of incomingEdges) {
      const meta = edge.metadata as Record<string, unknown> | null;
      const evidenceSites = Array.isArray(meta?.evidenceSites) ? meta.evidenceSites : null;
      if (evidenceSites) {
        for (const site of evidenceSites) {
          if (
            site &&
            typeof site === "object" &&
            typeof (site as { filePath?: unknown }).filePath === "string" &&
            typeof (site as { line?: unknown }).line === "number"
          ) {
            const fp = (site as { filePath: string }).filePath;
            const ln = (site as { line: number }).line;
            const set = verifiedSitesByFile.get(fp) ?? new Set<number>();
            set.add(ln);
            verifiedSitesByFile.set(fp, set);
          }
        }
      } else if (
        meta &&
        typeof meta.sourceFilePath === "string" &&
        typeof meta.sourceLine === "number"
      ) {
        const set = verifiedSitesByFile.get(meta.sourceFilePath) ?? new Set<number>();
        set.add(meta.sourceLine);
        verifiedSitesByFile.set(meta.sourceFilePath, set);
      } else if (edge.sourceNode?.filePath && edge.sourceNode.startLine) {
        const set = verifiedSitesByFile.get(edge.sourceNode.filePath) ?? new Set<number>();
        set.add(edge.sourceNode.startLine);
        verifiedSitesByFile.set(edge.sourceNode.filePath, set);
      }
    }
  }

  // Deterministic batched file retrieval (includes graph-evidence-only files)
  const verifiedPaths = [...verifiedSitesByFile.keys()];
  const fileWhere =
    verifiedPaths.length > 0
      ? {
          repositoryId: repo.id,
          OR: [
            { content: { contains: params.symbol, mode: "default" as const } },
            { filePath: { in: verifiedPaths } },
          ],
        }
      : {
          repositoryId: repo.id,
          content: { contains: params.symbol, mode: "default" as const },
        };

  const maxReferenceFiles = deps.maxReferenceFiles ?? MAX_REFERENCE_FILES;
  const refBatchSize = deps.fileBatchSize ?? 100;
  const files: Array<{ filePath: string; content: string; commitSha: string }> = [];
  const seenPaths = new Set<string>();
  let skip = 0;
  let truncated = false;

  while (true) {
    const batch = await db.repositoryFile.findMany({
      where: fileWhere,
      select: {
        filePath: true,
        content: true,
        commitSha: true,
      },
      orderBy: [{ filePath: "asc" }],
      skip,
      take: refBatchSize,
    });

    if (batch.length === 0) break;

    let hitLimit = false;
    for (const row of batch) {
      if (seenPaths.has(row.filePath)) continue;
      seenPaths.add(row.filePath);
      if (indexedCommit && row.commitSha && row.commitSha !== indexedCommit) {
        continue;
      }
      if (files.length >= maxReferenceFiles) {
        truncated = true;
        hitLimit = true;
        break;
      }
      files.push(row);
    }

    if (hitLimit || batch.length < refBatchSize) break;
    skip += batch.length;
  }

  // Identifier-boundary regex prevents substring false positives (e.g. `user` matching `userId`)
  const boundaryRegex = new RegExp(
    `(?<![A-Za-z0-9_$])${escapeRegExp(params.symbol)}(?![A-Za-z0-9_$])`,
  );

  const branch = repo.currentRevision?.branch ?? repo.defaultBranch;
  const groups = files
    .map((file) => {
      const lines = file.content.split(/\r?\n/);
      const verifiedLines = verifiedSitesByFile.get(file.filePath);
      const references: Array<{
        line: number;
        snippet: string;
        isDefinition: boolean;
        verified: boolean;
      }> = [];
      for (let i = 0; i < lines.length; i++) {
        const lineNum = i + 1;
        const text = lines[i] ?? "";
        const isDef = file.filePath === defNode.filePath && lineNum === defNode.startLine;
        const isVerifiedEdge = Boolean(verifiedLines?.has(lineNum));
        if (isDef || isVerifiedEdge || boundaryRegex.test(text)) {
          references.push({
            line: lineNum,
            snippet: text.trim().slice(0, MAX_SNIPPET_LENGTH),
            isDefinition: isDef,
            verified: isDef || isVerifiedEdge,
          });
        }
      }
      return {
        repo: repo.fullName,
        branch,
        path: file.filePath,
        references,
      };
    })
    .filter((g) => g.references.length > 0);

  const totalReferences = groups.reduce((sum, g) => sum + g.references.length, 0);
  const verifiedReferences = groups.reduce(
    (sum, g) => sum + g.references.filter((r) => r.verified).length,
    0,
  );

  return {
    repo: repo.fullName,
    commit: indexedCommit,
    symbol: defNode.name,
    kind: defNode.kind.charAt(0) + defNode.kind.slice(1).toLowerCase(),
    definedAtLine: defNode.startLine ?? null,
    totalReferences,
    verifiedReferences,
    totalFiles: groups.length,
    truncated,
    groups,
  };
}

export async function getSearchFacetsForUser(
  actorUserId: string,
  workspaceId?: string,
  deps: CodeSearchServiceDeps = {},
): Promise<SearchFacetsResponse> {
  const db = deps.db ?? prisma;
  const { repositories } = await loadReadableUserRepositories(actorUserId, workspaceId, deps);
  const repoIds = repositories.map((r) => r.id);

  const languageRows = repoIds.length
    ? await db.repositoryFile.findMany({
        where: { repositoryId: { in: repoIds } },
        distinct: ["language"],
        select: { language: true },
      })
    : [];

  const branches = new Set<string>();
  for (const repo of repositories) {
    branches.add(repo.defaultBranch);
    if (repo.currentRevision?.branch) {
      branches.add(repo.currentRevision.branch);
    }
  }

  return {
    repositories: repositories.map((r) => ({
      id: r.id,
      fullName: r.fullName,
      defaultBranch: r.defaultBranch,
      indexingStatus: r.indexingStatus,
      contentIndexed: Boolean(r.contentIndexedAt),
    })),
    languages: languageRows.map((l) => l.language).sort(),
    branches: [...branches].sort(),
  };
}
