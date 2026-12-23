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

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const MAX_SNIPPET_LENGTH = 140;
const PREVIEW_WINDOW_RADIUS = 60;
const MAX_QUERY_LENGTH = 300;
const MAX_REGEX_LENGTH = 160;
const PAGE_LIMIT_DEFAULT = 20;

export const searchQuerySchema = z.object({
  q: z.string().max(MAX_QUERY_LENGTH).default(""),
  scope: z.enum(["all", "code", "symbols", "files"]).default("all"),
  workspaceId: z.string().trim().min(1).optional(),
  repo: z.array(z.string().trim().min(1)).default([]),
  lang: z.array(z.string().trim().min(1)).default([]),
  path: z.string().trim().max(260).default(""),
  branch: z.string().trim().max(120).default(""),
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
  ref: z.string().trim().optional(),
});

/**
 * Rejects regexes prone to catastrophic backtracking before compiling.
 */
export function compileSafeRegex(pattern: string, caseSensitive: boolean): RegExp {
  if (pattern.length > MAX_REGEX_LENGTH) {
    throw new ServiceError("BAD_REQUEST", 400, "Regular expression is too long.");
  }
  // Reject nested quantifiers such as (a+)+, (.*)*, ([a-z]+){2,}
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(pattern)) {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      "Regular expression contains nested quantifiers and was rejected for safety.",
    );
  }
  try {
    return new RegExp(pattern, caseSensitive ? "g" : "gi");
  } catch (error) {
    throw new ServiceError(
      "BAD_REQUEST",
      400,
      error instanceof Error ? `Invalid regular expression: ${error.message}` : "Invalid regular expression.",
    );
  }
}

export interface ParsedSearchTokens {
  readonly term: string;
  readonly repos: string[];
  readonly langs: string[];
  readonly path: string;
  readonly branch: string;
}

export function parseSearchInput(
  rawQuery: string,
  explicit: {
    repos: readonly string[];
    langs: readonly string[];
    path: string;
    branch: string;
  },
): ParsedSearchTokens {
  const repos = new Set(explicit.repos.map((r) => r.toLowerCase()));
  const langs = new Set(explicit.langs.map((l) => l.toLowerCase()));
  let pathFilter = explicit.path;
  let branchFilter = explicit.branch;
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
      branchFilter = token.slice(7);
    } else {
      remainingTerms.push(token);
    }
  }

  return {
    term: remainingTerms.join(" "),
    repos: [...repos],
    langs: [...langs],
    path: pathFilter,
    branch: branchFilter,
  };
}

function findLineMatchRanges(
  line: string,
  term: string,
  caseSensitive: boolean,
  compiledRegex: RegExp | null,
): MatchRange[] {
  if (!term) return [];
  const ranges: MatchRange[] = [];
  if (compiledRegex) {
    compiledRegex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = compiledRegex.exec(line)) !== null) {
      if (match[0].length === 0) {
        compiledRegex.lastIndex += 1;
        continue;
      }
      ranges.push([match.index, match.index + match[0].length]);
      if (ranges.length >= 12) break;
    }
    return ranges;
  }

  const haystack = caseSensitive ? line : line.toLowerCase();
  const needle = caseSensitive ? term : term.toLowerCase();
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    ranges.push([idx, idx + needle.length]);
    idx += needle.length;
    if (ranges.length >= 12) break;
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
      parsed.branch &&
      (repo.currentRevision?.branch ?? repo.defaultBranch).toLowerCase() !==
        parsed.branch.toLowerCase()
    ) {
      return false;
    }
    return true;
  });

  const partialRepos: PartialIndexingRepo[] = [];
  for (const repo of filteredRepos) {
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
    } else if (!repo.contentIndexedAt) {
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
      partial: { repos: partialRepos },
      groups: [],
      nextCursor: null,
      githubAccessRevoked,
    };
  }

  const repoById = new Map(filteredRepos.map((r) => [r.id, r]));

  // Candidate files from RepositoryFile
  const files = await db.repositoryFile.findMany({
    where: {
      repositoryId: { in: searchableRepoIds },
      ...(parsed.path ? { filePath: { contains: parsed.path, mode: "insensitive" } } : {}),
      ...(parsed.langs.length
        ? {
            OR: parsed.langs.map((l) => ({
              language: { equals: l, mode: "insensitive" },
            })),
          }
        : {}),
      ...(parsed.term && params.scope !== "files" && !params.regex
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
        : parsed.term && params.scope === "files" && !params.regex
          ? {
              filePath: {
                contains: parsed.term,
                mode: params.caseSensitive ? "default" : "insensitive",
              },
            }
          : {}),
    },
    select: {
      id: true,
      repositoryId: true,
      commitSha: true,
      filePath: true,
      language: true,
      content: true,
    },
    take: 250,
  });

  // Load symbol definitions for definition boosting and scope=symbols
  const symbolNodes = parsed.term
    ? await db.graphNode.findMany({
        where: {
          repositoryId: { in: searchableRepoIds },
          kind: { notIn: ["FILE", "MODULE"] },
          name: params.regex
            ? undefined
            : {
                contains: parsed.term,
                mode: params.caseSensitive ? "default" : "insensitive",
              },
        },
        select: {
          repositoryId: true,
          filePath: true,
          name: true,
          startLine: true,
        },
        take: 500,
      })
    : [];

  const defsByFile = new Map<string, Set<number>>();
  const exactSymbolFiles = new Set<string>();
  for (const node of symbolNodes) {
    const key = `${node.repositoryId}:${node.filePath}`;
    if (node.startLine) {
      const set = defsByFile.get(key) ?? new Set<number>();
      set.add(node.startLine);
      defsByFile.set(key, set);
    }
    if (
      parsed.term &&
      (params.caseSensitive
        ? node.name === parsed.term
        : node.name.toLowerCase() === parsed.term.toLowerCase())
    ) {
      exactSymbolFiles.add(key);
    }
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
    group: SearchResultGroup;
  }

  const scoredGroups: ScoredGroup[] = [];

  for (const file of files) {
    const repo = repoById.get(file.repositoryId);
    if (!repo) continue;

    const fileKey = `${file.repositoryId}:${file.filePath}`;
    const defLines = defsByFile.get(fileKey) ?? new Set<number>();
    const matches: SearchMatchItem[] = [];

    if (params.scope === "files") {
      const ranges = parsed.term
        ? findLineMatchRanges(file.filePath, parsed.term, params.caseSensitive, compiledRegex)
        : [];
      if (!parsed.term || ranges.length > 0) {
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
        if (params.scope === "symbols" && !defLines.has(lineNum)) {
          continue;
        }
        const lineText = lines[i] ?? "";
        const rawRanges = findLineMatchRanges(
          lineText,
          parsed.term,
          params.caseSensitive,
          compiledRegex,
        );
        if (rawRanges.length > 0) {
          const trimmed = buildTrimmedSnippet(lineText, rawRanges);
          matches.push({
            line: lineNum,
            isDefinition: defLines.has(lineNum),
            snippet: trimmed.snippet,
            ranges: trimmed.ranges,
          });
          if (matches.length >= 25) break;
        }
      }
    }

    if (!matches.length) continue;

    const hasDef = matches.some((m) => m.isDefinition);
    const hasExactSymbol = exactSymbolFiles.has(fileKey);
    const score = (hasDef ? 1000 : 0) + (hasExactSymbol ? 500 : 0) + matches.length;

    scoredGroups.push({
      score,
      group: {
        repositoryId: repo.id,
        workspaceId: repo.workspaceId,
        repo: repo.fullName,
        branch: repo.currentRevision?.branch ?? repo.defaultBranch,
        path: file.filePath,
        language: file.language,
        commit: repo.contentCommitSha ?? repo.currentRevision?.commitSha ?? null,
        indexedAt: repo.contentIndexedAt?.toISOString() ?? null,
        stale: staleByRepoId.get(repo.id) ?? null,
        matchCount: matches.length,
        matches,
      },
    });
  }

  scoredGroups.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return `${a.group.repo}:${a.group.path}`.localeCompare(`${b.group.repo}:${b.group.path}`);
  });

  const offset = params.cursor ? Math.max(0, Number.parseInt(params.cursor, 10) || 0) : 0;
  const pagedGroups = scoredGroups.slice(offset, offset + params.limit).map((s) => s.group);
  const nextCursor =
    offset + params.limit < scoredGroups.length ? String(offset + params.limit) : null;

  const totalMatches = scoredGroups.reduce((sum, item) => sum + item.group.matchCount, 0);
  const tookMs = Date.now() - startedAt;

  // Log query metadata only (never log code or file contents)
  console.info(
    JSON.stringify({
      event: "code_search",
      scope: params.scope,
      queryLength: params.q.length,
      repoFilters: parsed.repos.length,
      langFilters: parsed.langs.length,
      totalMatches,
      totalFiles: scoredGroups.length,
      tookMs,
    }),
  );

  return {
    query: params.q,
    tookMs,
    totalMatches,
    totalFiles: scoredGroups.length,
    partial: { repos: partialRepos },
    groups: pagedGroups,
    nextCursor,
    githubAccessRevoked,
  };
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

  const allLines = file.content.split(/\r?\n/);
  const startLine = Math.max(1, params.line - PREVIEW_WINDOW_RADIUS);
  const endLine = Math.min(allLines.length, params.line + PREVIEW_WINDOW_RADIUS);

  const lines = allLines.slice(startLine - 1, endLine).map((text, idx) => ({
    n: startLine + idx,
    text,
  }));

  const compiledRegex =
    params.regex && params.q ? compileSafeRegex(params.q, params.caseSensitive) : null;
  const matchedLines = params.q
    ? lines
        .filter(
          (l) =>
            findLineMatchRanges(l.text, params.q!, params.caseSensitive, compiledRegex).length > 0,
        )
        .map((l) => l.n)
    : [params.line];

  const symbolNodes = await db.graphNode.findMany({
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
    take: 50,
  });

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

  const defNode = await db.graphNode.findFirst({
    where: {
      repositoryId: repo.id,
      name: params.symbol,
      kind: { notIn: ["FILE", "MODULE"] },
    },
    select: {
      id: true,
      kind: true,
      name: true,
      filePath: true,
      startLine: true,
    },
  });

  if (!defNode) {
    return null;
  }

  const files = await db.repositoryFile.findMany({
    where: {
      repositoryId: repo.id,
      content: { contains: params.symbol, mode: "default" },
    },
    select: {
      filePath: true,
      content: true,
    },
    take: 50,
  });

  const branch = repo.currentRevision?.branch ?? repo.defaultBranch;
  const groups = files
    .map((file) => {
      const lines = file.content.split(/\r?\n/);
      const references: Array<{ line: number; snippet: string; isDefinition: boolean }> = [];
      for (let i = 0; i < lines.length; i++) {
        const lineNum = i + 1;
        const text = lines[i] ?? "";
        if (text.includes(params.symbol)) {
          references.push({
            line: lineNum,
            snippet: text.trim().slice(0, MAX_SNIPPET_LENGTH),
            isDefinition: file.filePath === defNode.filePath && lineNum === defNode.startLine,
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

  return {
    repo: repo.fullName,
    symbol: defNode.name,
    kind: defNode.kind.charAt(0) + defNode.kind.slice(1).toLowerCase(),
    definedAtLine: defNode.startLine ?? null,
    totalReferences,
    totalFiles: groups.length,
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
