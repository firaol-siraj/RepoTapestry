import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RE2JS } from "re2js";
import { ServiceError, toHttpErrorResponse } from "../src/lib/services/errors";
import { clearRepositoryAccessCache } from "../src/lib/services/repository-access-service";
import {
  compileSafeRegex,
  getFilePreviewForUser,
  getSymbolReferencesForUser,
  searchCodeForUser,
} from "../src/lib/services/code-search-service";
import { validateSafeRegexPattern } from "../src/lib/search/safe-regex";
import { RequestRaceGuard } from "../src/lib/search/request-guard";
import {
  formatPreviewErrorMessage,
  resolveSearchResultSelection,
} from "../src/lib/search/selection";
import type { GitHubClient } from "../src/lib/integrations/github-client";

interface MockFileRecord {
  id: string;
  repositoryId: string;
  commitSha: string;
  filePath: string;
  language: string;
  lineCount: number;
  content: string;
}

interface MockNodeRecord {
  id: string;
  repositoryId: string;
  kind: string;
  name: string;
  filePath: string;
  language: string;
  startLine: number | null;
}

type MockNodeOrder = Partial<Record<keyof MockNodeRecord, "asc" | "desc">>;
interface MockNodeQuery {
  where?: Record<string, unknown>;
  select?: Record<string, boolean>;
  orderBy?: MockNodeOrder | MockNodeOrder[];
  skip?: number;
  take?: number;
}

interface MockEdgeRecord {
  repositoryId: string;
  targetNodeId: string;
  type: string;
  metadata: Record<string, unknown> | null;
  sourceNode: { filePath: string; startLine: number | null };
}

function createStubGitHubClient(readableByToken: Record<string, string[]>): GitHubClient {
  return {
    listAccessibleRepositories: async () => {
      throw new Error("unused");
    },
    getRepositoryByFullName: async (token, owner, name) => {
      const fullName = `${owner}/${name}`.toLowerCase();
      const allowed = token ? (readableByToken[token] ?? []) : [];
      if (!allowed.includes(fullName)) {
        throw new ServiceError("NOT_FOUND", 404, "Not found");
      }
      return {
        externalId: "1",
        owner,
        name,
        fullName,
        description: null,
        visibility: "PRIVATE",
        defaultBranch: "main",
        url: `https://github.com/${fullName}`,
      };
    },
    getRepositoryById: async () => {
      throw new Error("unused");
    },
  };
}

function createInMemorySearchDeps({
  repos,
  files,
  nodes = [],
  edges = [],
  nodeQueries,
  nodePages,
  readableFullNames,
}: {
  repos: Array<Record<string, unknown>>;
  files: MockFileRecord[];
  nodes?: MockNodeRecord[];
  edges?: MockEdgeRecord[];
  nodeQueries?: MockNodeQuery[];
  nodePages?: string[][];
  readableFullNames: string[];
}) {
  clearRepositoryAccessCache();
  const now = new Date();

  const matchesContains = (value: string, filter?: { contains?: string; equals?: string; mode?: string }) => {
    if (!filter) return true;
    const insensitive = filter.mode === "insensitive";
    const hay = insensitive ? value.toLowerCase() : value;
    if (filter.contains !== undefined) {
      const needle = insensitive ? filter.contains.toLowerCase() : filter.contains;
      return hay.includes(needle);
    }
    if (filter.equals !== undefined) {
      const needle = insensitive ? filter.equals.toLowerCase() : filter.equals;
      return hay === needle;
    }
    return true;
  };

  const mockDb = {
    workspace: {
      findMany: async () => [
        {
          id: "ws_1",
          name: "acme-eng",
          slug: "acme-eng",
          createdAt: now,
          updatedAt: now,
          members: [{ role: "MEMBER" }],
          _count: { members: 1, repositories: repos.length },
        },
      ],
    },
    repository: {
      findMany: async () => repos,
    },
    repositoryFile: {
      findMany: async (args: {
        where?: Record<string, unknown>;
        skip?: number;
        take?: number;
      }) => {
        const where = args.where ?? {};
        let rows = files.filter((f) => {
          const repoFilter = where.repositoryId as { in?: string[] } | string | undefined;
          if (typeof repoFilter === "string" && f.repositoryId !== repoFilter) return false;
          if (repoFilter && typeof repoFilter === "object" && repoFilter.in && !repoFilter.in.includes(f.repositoryId)) {
            return false;
          }
          const fpFilter = where.filePath as { contains?: string; in?: string[]; mode?: string } | undefined;
          if (fpFilter?.in && !fpFilter.in.includes(f.filePath)) return false;
          if (fpFilter?.contains && !matchesContains(f.filePath, fpFilter)) return false;

          const contentFilter = where.content as { contains?: string; mode?: string } | undefined;
          if (contentFilter && !matchesContains(f.content, contentFilter)) return false;

          const orList = where.OR as Array<Record<string, unknown>> | undefined;
          if (orList && orList.length > 0) {
            const anyMatch = orList.some((clause) => {
              if (clause.language && !matchesContains(f.language, clause.language as { equals?: string; mode?: string })) {
                return false;
              }
              if (clause.content && !matchesContains(f.content, clause.content as { contains?: string; mode?: string })) {
                return false;
              }
              if (clause.filePath) {
                const fpClause = clause.filePath as { contains?: string; in?: string[]; mode?: string };
                if (fpClause.in) {
                  return fpClause.in.includes(f.filePath);
                }
                if (!matchesContains(f.filePath, fpClause)) {
                  return false;
                }
              }
              return Boolean(clause.language || clause.content || clause.filePath);
            });
            if (!anyMatch) return false;
          }
          return true;
        });

        rows = rows.sort((a, b) =>
          `${a.repositoryId}:${a.filePath}`.localeCompare(`${b.repositoryId}:${b.filePath}`),
        );
        const start = args.skip ?? 0;
        const end = args.take !== undefined ? start + args.take : rows.length;
        return rows.slice(start, end);
      },
      findUnique: async ({
        where,
      }: {
        where: { repositoryId_filePath: { repositoryId: string; filePath: string } };
      }) => {
        return (
          files.find(
            (f) =>
              f.repositoryId === where.repositoryId_filePath.repositoryId &&
              f.filePath === where.repositoryId_filePath.filePath,
          ) ?? null
        );
      },
    },
    graphNode: {
      findMany: async (args: MockNodeQuery) => {
        nodeQueries?.push(args);
        const where = args.where ?? {};
        const rows = nodes.filter((n) => {
          const repoFilter = where.repositoryId as { in?: string[] } | string | undefined;
          if (typeof repoFilter === "string" && n.repositoryId !== repoFilter) return false;
          if (repoFilter && typeof repoFilter === "object" && repoFilter.in && !repoFilter.in.includes(n.repositoryId)) {
            return false;
          }
          const fpFilter = where.filePath as { in?: string[]; contains?: string; mode?: string } | string | undefined;
          if (typeof fpFilter === "string" && n.filePath !== fpFilter) return false;
          if (fpFilter && typeof fpFilter === "object") {
            if (fpFilter.in && !fpFilter.in.includes(n.filePath)) return false;
            if (fpFilter.contains && !matchesContains(n.filePath, fpFilter)) return false;
          }
          const nameFilter = where.name as { contains?: string; mode?: string } | string | undefined;
          if (typeof nameFilter === "string" && n.name !== nameFilter) return false;
          if (nameFilter && typeof nameFilter === "object" && !matchesContains(n.name, nameFilter)) {
            return false;
          }
          const kindFilter = where.kind as { notIn?: string[] } | undefined;
          if (kindFilter?.notIn && kindFilter.notIn.includes(n.kind)) return false;
          const orList = where.OR as Array<{ language?: { equals?: string; mode?: string } }> | undefined;
          if (orList && orList.length > 0) {
            if (!orList.some((c) => c.language && matchesContains(n.language, c.language))) {
              return false;
            }
          }
          return true;
        });

        rows.sort((a, b) => {
          const orders = Array.isArray(args.orderBy) ? args.orderBy : args.orderBy ? [args.orderBy] : [];
          for (const order of orders) {
            for (const [field, direction] of Object.entries(order) as Array<[keyof MockNodeRecord, "asc" | "desc"]>) {
              const left = a[field];
              const right = b[field];
              if (left === right) continue;
              // PostgreSQL sorts nulls last for ascending order.
              const comparison = left === null ? 1 : right === null ? -1
                : typeof left === "number" && typeof right === "number" ? left - right
                : String(left).localeCompare(String(right));
              if (comparison) return direction === "asc" ? comparison : -comparison;
            }
          }
          return 0;
        });
        const start = args.skip ?? 0;
        const end = args.take !== undefined ? start + args.take : rows.length;
        const page = rows.slice(start, end);
        if (args.select?.id) nodePages?.push(page.map((node) => node.id));
        return page;
      },
      findFirst: async ({
        where,
      }: {
        where: { repositoryId: string; name: string; filePath?: string };
      }) => {
        return (
          nodes
            .filter(
              (n) =>
                n.repositoryId === where.repositoryId &&
                n.name === where.name &&
                (!where.filePath || n.filePath === where.filePath),
            )
            .sort((a, b) => a.filePath.localeCompare(b.filePath))[0] ?? null
        );
      },
    },
    graphEdge: {
      findMany: async ({ where }: { where: { repositoryId: string; targetNodeId: string; type: { in: string[] } } }) => {
        return edges.filter(
          (e) =>
            e.repositoryId === where.repositoryId &&
            e.targetNodeId === where.targetNodeId &&
            where.type.in.includes(e.type),
        );
      },
    },
  } as never;

  return {
    db: mockDb,
    getAccessToken: async () => "token_a",
    githubClient: createStubGitHubClient({ token_a: readableFullNames }),
    skipCache: true,
  };
}

describe("FR-08 code search production hardening", () => {
  it("1 & 3 & 7. Searches >250 files (including regex) with stable pagination and no duplicates", async () => {
    const now = new Date();
    const files: MockFileRecord[] = Array.from({ length: 320 }, (_, i) => {
      const num = String(i).padStart(3, "0");
      return {
        id: `f_${num}`,
        repositoryId: "repo_1",
        commitSha: "commit_111",
        filePath: `src/mod_${num}.ts`,
        language: "typescript",
        lineCount: 2,
        content: `export function handler_${num}() {\n  return "needle_${num}";\n}`,
      };
    });

    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "acme",
          name: "core",
          fullName: "acme/core",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "commit_111",
          currentRevision: { commitSha: "commit_111", branch: "main", indexedAt: now },
        },
      ],
      files,
      readableFullNames: ["acme/core"],
    });

    // Plain-text search across 320 files with pagination
    const page1 = await searchCodeForUser(
      "user_1",
      { q: "needle_", scope: "code", limit: 50 },
      deps,
    );
    assert.equal(page1.totalFiles, 320);
    assert.equal(page1.totalMatches, 320);
    assert.equal(page1.groups.length, 50);
    assert.equal(page1.truncated, false);
    assert.ok(page1.nextCursor);

    const seenPaths = new Set(page1.groups.map((g) => g.path));
    let cursor: string | null = page1.nextCursor;
    while (cursor) {
      const nextPage = await searchCodeForUser(
        "user_1",
        { q: "needle_", scope: "code", limit: 50, cursor },
        deps,
      );
      for (const g of nextPage.groups) {
        assert.equal(seenPaths.has(g.path), false, `Duplicate path ${g.path}`);
        seenPaths.add(g.path);
      }
      cursor = nextPage.nextCursor;
    }
    assert.equal(seenPaths.size, 320);

    // Regex search across >250 files (specifically matching file 315)
    const regexResult = await searchCodeForUser(
      "user_1",
      { q: "needle_31[5-9]", scope: "code", regex: true },
      deps,
    );
    assert.equal(regexResult.totalFiles, 5);
    assert.ok(regexResult.groups.some((g) => g.path === "src/mod_315.ts"));
  });

  it("2 & 4. Searches >500 graph nodes in symbols scope and enforces distinct scope semantics", async () => {
    const now = new Date();
    const files: MockFileRecord[] = [
      {
        id: "f_target",
        repositoryId: "repo_1",
        commitSha: "commit_222",
        filePath: "src/billing/target_name.ts",
        language: "typescript",
        lineCount: 3,
        content: "// path_only_file\nexport function computeInvoiceTotal() {}\nconst x = 1;",
      },
    ];
    const nodes: MockNodeRecord[] = Array.from({ length: 620 }, (_, i) => ({
      id: `n_${i}`,
      repositoryId: "repo_1",
      kind: "FUNCTION",
      name: i === 610 ? "computeInvoiceTotal" : `helperFn_${i}`,
      filePath: "src/billing/target_name.ts",
      language: "typescript",
      startLine: 2,
    }));

    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "acme",
          name: "core",
          fullName: "acme/core",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "commit_222",
          currentRevision: { commitSha: "commit_222", branch: "main", indexedAt: now },
        },
      ],
      files,
      nodes,
      readableFullNames: ["acme/core"],
    });

    const symRes = await searchCodeForUser(
      "user_1",
      { q: "computeInvoiceTotal", scope: "symbols" },
      deps,
    );
    assert.equal(symRes.totalFiles, 1);
    assert.equal(symRes.groups[0]?.matches[0]?.isDefinition, true);

    // "code" scope should NOT match file path only; "files" and "all" should
    const codeOnly = await searchCodeForUser("user_1", { q: "target_name", scope: "code" }, deps);
    assert.equal(codeOnly.totalFiles, 0);

    const filesOnly = await searchCodeForUser("user_1", { q: "target_name", scope: "files" }, deps);
    assert.equal(filesOnly.totalFiles, 1);

    const allScope = await searchCodeForUser("user_1", { q: "target_name", scope: "all" }, deps);
    assert.equal(allScope.totalFiles, 1);
  });

  it("5 & 6 & 16 & 17. Filters by repo, language, path, multiple branches, handles empty queries, and reports partial/stale states", async () => {
    const now = new Date();
    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "r_main",
          workspaceId: "ws_1",
          owner: "acme",
          name: "web",
          fullName: "acme/web",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_main",
          currentRevision: { commitSha: "sha_main", branch: "main", indexedAt: now },
        },
        {
          id: "r_rel",
          workspaceId: "ws_1",
          owner: "acme",
          name: "api",
          fullName: "acme/api",
          defaultBranch: "release/v2",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_rel",
          currentRevision: { commitSha: "sha_rel", branch: "release/v2", indexedAt: now },
        },
        {
          id: "r_idx",
          workspaceId: "ws_1",
          owner: "acme",
          name: "worker",
          fullName: "acme/worker",
          defaultBranch: "dev",
          indexingStatus: "INDEXING",
          contentIndexedAt: null,
          contentCommitSha: null,
          currentRevision: null,
        },
      ],
      files: [
        {
          id: "f1",
          repositoryId: "r_main",
          commitSha: "sha_main",
          filePath: "src/ui/button.tsx",
          language: "tsx",
          lineCount: 1,
          content: "export const tokenCheck = true;",
        },
        {
          id: "f2",
          repositoryId: "r_rel",
          commitSha: "sha_rel",
          filePath: "src/api/auth.ts",
          language: "typescript",
          lineCount: 1,
          content: "export const tokenCheck = true;",
        },
      ],
      readableFullNames: ["acme/web", "acme/api", "acme/worker"],
    });

    // Empty query returns empty results + partial indexing status
    const empty = await searchCodeForUser("user_1", { q: "" }, deps);
    assert.equal(empty.totalFiles, 0);
    assert.equal(empty.partial.repos.length, 1);
    assert.equal(empty.partial.repos[0]?.status, "INDEXING");

    // Multiple branches filter
    const multiBranch = await searchCodeForUser(
      "user_1",
      { q: "tokenCheck", branch: ["main", "release/v2"] },
      deps,
    );
    assert.equal(multiBranch.totalFiles, 2);

    // Language + path + repo filter
    const filtered = await searchCodeForUser(
      "user_1",
      { q: "tokenCheck", lang: ["typescript"], path: "src/api", repo: ["acme/api"] },
      deps,
    );
    assert.equal(filtered.totalFiles, 1);
    assert.equal(filtered.groups[0]?.repo, "acme/api");
  });

  it("8 & 9 & 10 & 11. Enforces revision consistency on preview & references, scans >50 files, and prevents substring false positives", async () => {
    const now = new Date();
    const files: MockFileRecord[] = Array.from({ length: 65 }, (_, i) => ({
      id: `rf_${i}`,
      repositoryId: "repo_1",
      commitSha: "sha_current",
      filePath: `src/callers/caller_${String(i).padStart(2, "0")}.ts`,
      language: "typescript",
      lineCount: 3,
      content:
        i === 0
          ? "export function user() {}\nconst userId = 1;\nuser();"
          : i === 1
            ? "const username = 'alice';\nconst getUser = () => null;"
            : "import { user } from './caller_00';\nuser();",
    }));

    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "acme",
          name: "core",
          fullName: "acme/core",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_current",
          currentRevision: { commitSha: "sha_current", branch: "main", indexedAt: now },
        },
      ],
      files,
      nodes: [
        {
          id: "def_user",
          repositoryId: "repo_1",
          kind: "FUNCTION",
          name: "user",
          filePath: "src/callers/caller_00.ts",
          language: "typescript",
          startLine: 1,
        },
      ],
      edges: [
        {
          repositoryId: "repo_1",
          targetNodeId: "def_user",
          type: "CALLS",
          metadata: { sourceFilePath: "src/callers/caller_02.ts", sourceLine: 2 },
          sourceNode: { filePath: "src/callers/caller_02.ts", startLine: 2 },
        },
      ],
      readableFullNames: ["acme/core"],
    });

    // Preview at matching commit succeeds
    const preview = await getFilePreviewForUser(
      "user_1",
      { repo: "acme/core", path: "src/callers/caller_00.ts", ref: "sha_current", line: 1 },
      deps,
    );
    assert.equal(preview.commit, "sha_current");

    // Preview at stale/non-existent commit rejects with 404
    await assert.rejects(
      () =>
        getFilePreviewForUser(
          "user_1",
          { repo: "acme/core", path: "src/callers/caller_00.ts", ref: "sha_old_missing", line: 1 },
          deps,
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );

    // References at stale commit rejects with 404
    await assert.rejects(
      () =>
        getSymbolReferencesForUser(
          "user_1",
          { repo: "acme/core", symbol: "user", ref: "sha_old_missing" },
          deps,
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );

    // References across >50 files: caller_01 only has `username` and `getUser`, so it MUST be excluded!
    const refs = await getSymbolReferencesForUser(
      "user_1",
      { repo: "acme/core", symbol: "user", ref: "sha_current" },
      deps,
    );
    assert.ok(refs);
    assert.equal(refs.commit, "sha_current");
    assert.equal(refs.totalFiles, 64); // 65 files minus caller_01
    assert.equal(refs.groups.some((g) => g.path.endsWith("caller_01.ts")), false);
    // caller_00 line 2 (`const userId = 1;`) should NOT match
    const caller00 = refs.groups.find((g) => g.path.endsWith("caller_00.ts"));
    assert.deepEqual(
      caller00?.references.map((r) => r.line),
      [1, 3],
    );
    assert.equal(caller00?.references[0]?.verified, true);
    assert.equal(caller00?.references[1]?.verified, false);
    // caller_02 line 2 has GraphEdge evidence -> verified: true
    const caller02 = refs.groups.find((g) => g.path.endsWith("caller_02.ts"));
    assert.equal(caller02?.references.find((r) => r.line === 2)?.verified, true);
  });

  it("12. Rejects unsupported RE2 syntax (lookarounds, backreferences, invalid repeats, malformed) and compiles valid patterns with RE2JS", () => {
    const invalidPatterns = [
      "(?=foo)bar",
      "(?!foo)bar",
      "(?<=foo)bar",
      "(a)\\1",
      "(?<g>a)\\k<g>",
      "a{2000}",
      "[unclosed",
      "a".repeat(161),
    ];
    for (const pattern of invalidPatterns) {
      assert.ok(validateSafeRegexPattern(pattern) !== null, `Expected invalid pattern to be rejected: ${pattern}`);
      assert.throws(
        () => compileSafeRegex(pattern, false),
        (err: unknown) => err instanceof ServiceError && err.statusCode === 400,
      );
    }

    // Valid RE2 patterns (including nested quantifiers and bounded/unbounded repeats) are accepted
    assert.equal(validateSafeRegexPattern("verify[A-Z][a-zA-Z0-9_]{1,40}"), null);
    assert.equal(validateSafeRegexPattern("item_[0-9]{3}"), null);
    assert.equal(validateSafeRegexPattern("a{2,}"), null);
    assert.equal(validateSafeRegexPattern("(a+)+"), null);
    assert.ok(compileSafeRegex("verify(Stripe|Webhook)Signature", true) instanceof RE2JS);
  });

  it("13 & 14. RequestRaceGuard invalidates aborted requests, handles replacements, disposal, and stale completions", () => {
    const guard = new RequestRaceGuard();
    const first = guard.begin();
    assert.equal(first.signal.aborted, false);
    assert.equal(guard.isLatest(first.requestId), true);

    // Explicit abortCurrent() must invalidate the current request ID
    guard.abortCurrent();
    assert.equal(first.signal.aborted, true);
    assert.equal(guard.isLatest(first.requestId), false);

    // Replacement request supersedes previous request
    const second = guard.begin();
    assert.equal(second.signal.aborted, false);
    assert.equal(guard.isLatest(second.requestId), true);
    assert.equal(guard.isLatest(first.requestId), false);

    const third = guard.begin();
    assert.equal(second.signal.aborted, true);
    assert.equal(guard.isLatest(second.requestId), false);
    assert.equal(guard.isLatest(third.requestId), true);

    guard.dispose();
    assert.equal(third.signal.aborted, true);
    assert.equal(guard.isLatest(third.requestId), false);
  });

  it("18. Includes graph-evidence-only symbol references when file content lacks the symbol name", async () => {
    const now = new Date();
    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "acme",
          name: "core",
          fullName: "acme/core",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_1",
          currentRevision: { commitSha: "sha_1", branch: "main", indexedAt: now },
        },
      ],
      files: [
        {
          id: "f_def",
          repositoryId: "repo_1",
          commitSha: "sha_1",
          filePath: "src/billing/invoice.ts",
          language: "typescript",
          lineCount: 1,
          content: "export function chargeInvoice() {}",
        },
        {
          id: "f_alias",
          repositoryId: "repo_1",
          commitSha: "sha_1",
          filePath: "src/api/checkout.ts",
          language: "typescript",
          lineCount: 2,
          content: "import { chargeInvoice as runBilling } from '../billing/invoice';\nrunBilling();",
        },
        {
          id: "f_no_literal",
          repositoryId: "repo_1",
          commitSha: "sha_1",
          filePath: "src/api/reexport_caller.ts",
          language: "typescript",
          lineCount: 2,
          // Content does NOT contain the literal string "chargeInvoice"
          content: "import { runBilling } from './checkout';\nexport const handler = () => runBilling();",
        },
      ],
      nodes: [
        {
          id: "node_charge",
          repositoryId: "repo_1",
          kind: "FUNCTION",
          name: "chargeInvoice",
          filePath: "src/billing/invoice.ts",
          language: "typescript",
          startLine: 1,
        },
      ],
      edges: [
        {
          repositoryId: "repo_1",
          targetNodeId: "node_charge",
          type: "CALLS",
          metadata: { sourceFilePath: "src/api/reexport_caller.ts", sourceLine: 2 },
          sourceNode: { filePath: "src/api/reexport_caller.ts", startLine: 2 },
        },
      ],
      readableFullNames: ["acme/core"],
    });

    const refs = await getSymbolReferencesForUser(
      "user_1",
      { repo: "acme/core", symbol: "chargeInvoice", ref: "sha_1" },
      deps,
    );
    assert.ok(refs);
    const edgeOnlyGroup = refs.groups.find((g) => g.path === "src/api/reexport_caller.ts");
    assert.ok(edgeOnlyGroup, "Expected graph-evidence-only file to be included");
    assert.equal(edgeOnlyGroup.references.length, 1);
    assert.equal(edgeOnlyGroup.references[0]?.line, 2);
    assert.equal(edgeOnlyGroup.references[0]?.verified, true);
  });

  it("19. Enforces accurate UTF-8 byte & file caps without false truncation on exact limits", async () => {
    const now = new Date();
    const emoji = "🚀"; // 2 UTF-16 code units, 4 UTF-8 bytes
    const lineContent = `const m = "${emoji.repeat(5)}"; // needle`; // 19 chars + 20 bytes for 5 emojis = 39 chars, 49 UTF-8 bytes
    const lineUtf8Bytes = Buffer.byteLength(lineContent, "utf8");
    assert.ok(lineUtf8Bytes > lineContent.length, "Expected multibyte UTF-8 length > UTF-16 length");

    const baseRepo = {
      id: "repo_1",
      workspaceId: "ws_1",
      owner: "acme",
      name: "core",
      fullName: "acme/core",
      defaultBranch: "main",
      indexingStatus: "READY",
      contentIndexedAt: now,
      contentCommitSha: "sha_1",
      currentRevision: { commitSha: "sha_1", branch: "main", indexedAt: now },
    };

    const threeFiles: MockFileRecord[] = [0, 1, 2].map((i) => ({
      id: `f_${i}`,
      repositoryId: "repo_1",
      commitSha: "sha_1",
      filePath: `src/f_${i}.ts`,
      language: "typescript",
      lineCount: 1,
      content: lineContent,
    }));

    const deps = createInMemorySearchDeps({
      repos: [baseRepo],
      files: threeFiles,
      nodes: [
        {
          id: "n_needle",
          repositoryId: "repo_1",
          kind: "VARIABLE",
          name: "needle",
          filePath: "src/f_0.ts",
          language: "typescript",
          startLine: 1,
        },
      ],
      readableFullNames: ["acme/core"],
    });

    // Exact file cap (3 files, maxCandidateFiles: 3, batchSize: 3) -> NOT truncated
    const exactFileCap = await searchCodeForUser(
      "user_1",
      { q: "needle", scope: "code" },
      { ...deps, maxCandidateFiles: 3, fileBatchSize: 3 },
    );
    assert.equal(exactFileCap.totalFiles, 3);
    assert.equal(exactFileCap.truncated, false);

    // Exceeding file cap (3 files, maxCandidateFiles: 2) -> truncated
    const exceededFileCap = await searchCodeForUser(
      "user_1",
      { q: "needle", scope: "code" },
      { ...deps, maxCandidateFiles: 2, fileBatchSize: 2 },
    );
    assert.equal(exceededFileCap.totalFiles, 2);
    assert.equal(exceededFileCap.truncated, true);

    // Exact UTF-8 byte cap (3 * lineUtf8Bytes) -> NOT truncated
    const exactByteCap = await searchCodeForUser(
      "user_1",
      { q: "needle", scope: "code" },
      { ...deps, maxScannedBytes: lineUtf8Bytes * 3, fileBatchSize: 2 },
    );
    assert.equal(exactByteCap.totalFiles, 3);
    assert.equal(exactByteCap.truncated, false);

    // Exceeding UTF-8 byte cap (fits 2 files, 3rd exceeds budget; note UTF-16 length*3 would have fit!)
    const exceededByteCap = await searchCodeForUser(
      "user_1",
      { q: "needle", scope: "code" },
      { ...deps, maxScannedBytes: lineUtf8Bytes * 2 + 5, fileBatchSize: 2 },
    );
    assert.equal(exceededByteCap.totalFiles, 2);
    assert.equal(exceededByteCap.truncated, true);

    // Exact reference cap (3 files, maxReferenceFiles: 3) -> NOT truncated
    const exactRefCap = await getSymbolReferencesForUser(
      "user_1",
      { repo: "acme/core", symbol: "needle", ref: "sha_1" },
      { ...deps, maxReferenceFiles: 3, fileBatchSize: 3 },
    );
    assert.ok(exactRefCap);
    assert.equal(exactRefCap.totalFiles, 3);
    assert.equal(exactRefCap.truncated, false);

    // Exceeding reference cap (3 files, maxReferenceFiles: 2) -> truncated
    const exceededRefCap = await getSymbolReferencesForUser(
      "user_1",
      { repo: "acme/core", symbol: "needle", ref: "sha_1" },
      { ...deps, maxReferenceFiles: 2, fileBatchSize: 2 },
    );
    assert.ok(exceededRefCap);
    assert.equal(exceededRefCap.totalFiles, 2);
    assert.equal(exceededRefCap.truncated, true);
  });

  it("20. Safely executes adversarial ReDoS patterns in linear time with RE2JS on long non-matching lines", () => {
    const adversarial = [
      "(\\w|\\d)+!",
      "([a-z]|a)+!",
      "(a|.)+!",
      ".*.*.*.*!",
      "((a|aa)|b)+!",
      "((a|aa)a)+!",
    ];
    const longNonMatching = "a".repeat(20_000);
    for (const pattern of adversarial) {
      assert.equal(validateSafeRegexPattern(pattern), null);
      const compiled = compileSafeRegex(pattern, false);
      const t0 = Date.now();
      assert.equal(compiled.test(longNonMatching), false);
      assert.ok(Date.now() - t0 < 200, `Pattern ${pattern} took too long`);
    }
  });

  function createSymbolPaginationFixture(nodes: MockNodeRecord[], options: {
    nodeQueries?: MockNodeQuery[];
    nodePages?: string[][];
  } = {}) {
    const now = new Date();
    const lineCount = Math.max(1, ...nodes.map((node) => node.startLine ?? 1));
    return createInMemorySearchDeps({
      repos: [{
        id: "repo_1", workspaceId: "ws_1", owner: "acme", name: "core",
        fullName: "acme/core", defaultBranch: "main", indexingStatus: "READY",
        contentIndexedAt: now, contentCommitSha: "sha_1",
        currentRevision: { commitSha: "sha_1", branch: "main", indexedAt: now },
      }],
      files: [{
        id: "file_1", repositoryId: "repo_1", commitSha: "sha_1",
        filePath: "src/shared.ts", language: "typescript", lineCount,
        content: Array.from({ length: lineCount }, () => "export function symbol() {}").join("\n"),
      }],
      nodes,
      readableFullNames: ["acme/core"],
      ...options,
    });
  }

  function symbolNode(id: string, name: string, startLine: number | null = 1): MockNodeRecord {
    return {
      id, name, startLine, repositoryId: "repo_1", kind: "FUNCTION",
      filePath: "src/shared.ts", language: "typescript",
    };
  }

  it("keeps different IDs with identical names and start lines as distinct candidates", async () => {
    const nodes = [symbolNode("a", "same"), symbolNode("b", "same")];
    const deps = createSymbolPaginationFixture(nodes);
    const limited = await searchCodeForUser("user_1", { q: "same", scope: "symbols" }, {
      ...deps, fileBatchSize: 1, maxSymbolCandidates: 1,
    });
    assert.equal(limited.truncated, true);
    const exact = await searchCodeForUser("user_1", { q: "same", scope: "symbols" }, {
      ...deps, fileBatchSize: 1, maxSymbolCandidates: 2,
    });
    assert.equal(exact.truncated, false);
    // Results remain grouped by line even when multiple graph nodes share it.
    assert.equal(exact.totalMatches, 1);
  });

  it("keeps different symbols sharing a file and start line as distinct candidates", async () => {
    const deps = createSymbolPaginationFixture([symbolNode("a", "first"), symbolNode("b", "second")]);
    const result = await searchCodeForUser("user_1", { q: ".", scope: "symbols", regex: true }, {
      ...deps, fileBatchSize: 1, maxSymbolCandidates: 1,
    });
    assert.equal(result.truncated, true);
  });

  it("orders tied graph records by ID across database pages regardless of insertion order", async () => {
    const nodes = ["d", "b", "c", "a"].map((id) => symbolNode(id, "same"));
    for (const input of [nodes, [...nodes].reverse()]) {
      const nodeQueries: MockNodeQuery[] = [];
      const nodePages: string[][] = [];
      const deps = createSymbolPaginationFixture(input, { nodeQueries, nodePages });
      const result = await searchCodeForUser("user_1", { q: "same", scope: "symbols" }, {
        ...deps, fileBatchSize: 2,
      });
      assert.equal(result.truncated, false);
      assert.deepEqual(nodePages, [["a", "b"], ["c", "d"], []]);
      assert.deepEqual(nodeQueries.map((query) => query.skip), [0, 2, 4]);
      for (const query of nodeQueries) {
        assert.equal(query.select?.id, true);
        assert.deepEqual(query.orderBy, [
          { repositoryId: "asc" }, { filePath: "asc" }, { startLine: "asc" }, { id: "asc" },
        ]);
      }
    }
  });

  it("applies the candidate cap after regex filtering across database batches", async () => {
    const nodes = ["other", "match_a", "other_b", "other_c", "match_b", "other_d", "match_c", "other_e"]
      .map((name, index) => symbolNode(`n${index}`, name, index + 1));
    const nodePages: string[][] = [];
    const deps = createSymbolPaginationFixture(nodes, { nodePages });
    const exact = await searchCodeForUser("user_1", { q: "^match_[ab]$", scope: "symbols", regex: true }, {
      ...deps, fileBatchSize: 2, maxSymbolCandidates: 2,
    });
    assert.equal(exact.truncated, false);
    assert.equal(exact.totalMatches, 2);
    assert.ok(nodePages.length > 2);
    const over = await searchCodeForUser("user_1", { q: "^match_", scope: "symbols", regex: true }, {
      ...deps, fileBatchSize: 2, maxSymbolCandidates: 2,
    });
    assert.equal(over.truncated, true);
    assert.equal(over.totalMatches, 2);
  });

  it("21. Enforces exact 5,000 symbol candidate cap without false truncation", async () => {
    const now = new Date();
    const baseRepo = {
      id: "repo_1",
      workspaceId: "ws_1",
      owner: "acme",
      name: "core",
      fullName: "acme/core",
      defaultBranch: "main",
      indexingStatus: "READY",
      contentIndexedAt: now,
      contentCommitSha: "sha_1",
      currentRevision: { commitSha: "sha_1", branch: "main", indexedAt: now },
    };

    const makeFilesAndNodes = (count: number) => {
      const fileCount = Math.ceil(count / 50);
      const files: MockFileRecord[] = Array.from({ length: fileCount }, (_, fi) => ({
        id: `sf_${fi}`,
        repositoryId: "repo_1",
        commitSha: "sha_1",
        filePath: `src/syms_${String(fi).padStart(3, "0")}.ts`,
        language: "typescript",
        lineCount: 50,
        content: Array.from({ length: 50 }, (_, li) => `export function sym_${fi}_${li}() {}`).join("\n"),
      }));
      const nodes: MockNodeRecord[] = Array.from({ length: count }, (_, idx) => {
        const fi = Math.floor(idx / 50);
        const li = idx % 50;
        return {
          id: `sn_${idx}`,
          repositoryId: "repo_1",
          kind: "FUNCTION",
          name: `sym_${fi}_${li}`,
          filePath: `src/syms_${String(fi).padStart(3, "0")}.ts`,
          language: "typescript",
          startLine: li + 1,
        };
      });
      return { files, nodes };
    };

    // Fewer than 5,000 (100 symbols) -> truncated: false
    const under = makeFilesAndNodes(100);
    const underRes = await searchCodeForUser(
      "user_1",
      { q: "sym_", scope: "symbols" },
      createInMemorySearchDeps({
        repos: [baseRepo],
        files: under.files,
        nodes: under.nodes,
        readableFullNames: ["acme/core"],
      }),
    );
    assert.equal(underRes.truncated, false);
    assert.equal(underRes.totalMatches, 100);

    // Exactly 5,000 matching symbols -> truncated: false
    const exact = makeFilesAndNodes(5000);
    const exactRes = await searchCodeForUser(
      "user_1",
      { q: "sym_", scope: "symbols" },
      createInMemorySearchDeps({
        repos: [baseRepo],
        files: exact.files,
        nodes: exact.nodes,
        readableFullNames: ["acme/core"],
      }),
    );
    assert.equal(exactRes.truncated, false);
    assert.equal(exactRes.totalMatches, 5000);

    // More than 5,000 matching symbols (5,001) -> truncated: true, capped at 5,000
    const over = makeFilesAndNodes(5001);
    const overRes = await searchCodeForUser(
      "user_1",
      { q: "sym_", scope: "symbols" },
      createInMemorySearchDeps({
        repos: [baseRepo],
        files: over.files,
        nodes: over.nodes,
        readableFullNames: ["acme/core"],
      }),
    );
    assert.equal(overRes.truncated, true);
    assert.equal(overRes.totalMatches, 5000);
  });

  it("22 & 23. Preserves deep-linked file/line selection and formats preview error states cleanly", () => {
    const groups = [
      {
        repositoryId: "r1",
        workspaceId: "ws_1",
        repo: "acme/core",
        branch: "main",
        path: "src/first.ts",
        language: "typescript",
        commit: "sha_1",
        indexedAt: null,
        stale: null,
        matchCount: 1,
        matches: [{ line: 4, isDefinition: false, snippet: "first", ranges: [] }],
      },
      {
        repositoryId: "r1",
        workspaceId: "ws_1",
        repo: "acme/core",
        branch: "main",
        path: "src/target.ts",
        language: "typescript",
        commit: "sha_1",
        indexedAt: null,
        stale: null,
        matchCount: 1,
        matches: [{ line: 12, isDefinition: true, snippet: "target", ranges: [] }],
      },
    ];

    // Valid deep-linked file and line preserved
    const valid = resolveSearchResultSelection(groups, "acme/core:src/target.ts", 42);
    assert.equal(valid?.key, "acme/core:src/target.ts");
    assert.equal(valid?.line, 42);

    // Missing deep-linked file falls back gracefully to first group
    const missing = resolveSearchResultSelection(groups, "acme/core:src/missing.ts", 42);
    assert.equal(missing?.key, "acme/core:src/first.ts");
    assert.equal(missing?.line, 4);

    // Normal search without URL file parameter picks first group
    const normal = resolveSearchResultSelection(groups, null, 1);
    assert.equal(normal?.key, "acme/core:src/first.ts");
    assert.equal(normal?.line, 4);

    // Clear preview error messages for 404, 409, and generic errors
    assert.ok(formatPreviewErrorMessage(404).includes("no longer available"));
    assert.ok(formatPreviewErrorMessage(409).includes("different revisions"));
    assert.equal(formatPreviewErrorMessage(500, "Custom API error"), "Custom API error");
  });

  it("24. Disambiguates identical symbol names in different files via optional filePath", async () => {
    const now = new Date();
    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "acme",
          name: "core",
          fullName: "acme/core",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_1",
          currentRevision: { commitSha: "sha_1", branch: "main", indexedAt: now },
        },
      ],
      files: [
        {
          id: "f_a",
          repositoryId: "repo_1",
          commitSha: "sha_1",
          filePath: "src/a/handler.ts",
          language: "typescript",
          lineCount: 1,
          content: "export function handler() {}",
        },
        {
          id: "f_b",
          repositoryId: "repo_1",
          commitSha: "sha_1",
          filePath: "src/b/handler.ts",
          language: "typescript",
          lineCount: 2,
          content: "export function handler() {}\nhandler();",
        },
      ],
      nodes: [
        {
          id: "node_a",
          repositoryId: "repo_1",
          kind: "FUNCTION",
          name: "handler",
          filePath: "src/a/handler.ts",
          language: "typescript",
          startLine: 1,
        },
        {
          id: "node_b",
          repositoryId: "repo_1",
          kind: "FUNCTION",
          name: "handler",
          filePath: "src/b/handler.ts",
          language: "typescript",
          startLine: 1,
        },
      ],
      edges: [
        {
          repositoryId: "repo_1",
          targetNodeId: "node_b",
          type: "CALLS",
          metadata: { sourceFilePath: "src/b/handler.ts", sourceLine: 2 },
          sourceNode: { filePath: "src/b/handler.ts", startLine: 2 },
        },
      ],
      readableFullNames: ["acme/core"],
    });

    const refsB = await getSymbolReferencesForUser(
      "user_1",
      { repo: "acme/core", symbol: "handler", filePath: "src/b/handler.ts", ref: "sha_1" },
      deps,
    );
    assert.ok(refsB);
    assert.equal(refsB.verifiedReferences, 2); // definition in b + CALLS edge to node_b
    const bGroup = refsB.groups.find((g) => g.path === "src/b/handler.ts");
    assert.equal(bGroup?.references.find((r) => r.line === 1)?.isDefinition, true);
    assert.equal(bGroup?.references.find((r) => r.line === 2)?.verified, true);
  });

  it("25. Handles graph/file revision mismatch (409 references, degraded preview symbols) and API error mapping", async () => {
    const now = new Date();
    const deps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_1",
          workspaceId: "ws_1",
          owner: "acme",
          name: "core",
          fullName: "acme/core",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_old_files",
          currentRevision: { commitSha: "sha_new_graph", branch: "main", indexedAt: now },
        },
      ],
      files: [
        {
          id: "f_1",
          repositoryId: "repo_1",
          commitSha: "sha_old_files",
          filePath: "src/index.ts",
          language: "typescript",
          lineCount: 1,
          content: "export function boot() {}",
        },
      ],
      nodes: [
        {
          id: "n_boot",
          repositoryId: "repo_1",
          kind: "FUNCTION",
          name: "boot",
          filePath: "src/index.ts",
          language: "typescript",
          startLine: 1,
        },
      ],
      readableFullNames: ["acme/core"],
    });

    // Preview omits mismatched graph symbols instead of mixing revisions
    const preview = await getFilePreviewForUser(
      "user_1",
      { repo: "acme/core", path: "src/index.ts", ref: "sha_old_files", line: 1 },
      deps,
    );
    assert.equal(preview.commit, "sha_old_files");
    assert.deepEqual(preview.symbols, []);

    // Symbol references rejects with 409 CONFLICT
    try {
      await getSymbolReferencesForUser(
        "user_1",
        { repo: "acme/core", symbol: "boot" },
        deps,
      );
      assert.fail("Expected 409 ServiceError");
    } catch (err) {
      const httpRes = toHttpErrorResponse(err);
      assert.equal(httpRes.status, 409);
    }

    // Invalid / unsupported regex maps to HTTP 400
    try {
      await searchCodeForUser("user_1", { q: "(?=foo)bar", regex: true }, deps);
      assert.fail("Expected 400 ServiceError");
    } catch (err) {
      const httpRes = toHttpErrorResponse(err);
      assert.equal(httpRes.status, 400);
    }

    // Unauthorized symbol references maps to HTTP 404
    const unauthDeps = createInMemorySearchDeps({
      repos: [
        {
          id: "repo_secret",
          workspaceId: "ws_1",
          owner: "acme",
          name: "secret",
          fullName: "acme/secret",
          defaultBranch: "main",
          indexingStatus: "READY",
          contentIndexedAt: now,
          contentCommitSha: "sha_1",
          currentRevision: { commitSha: "sha_1", branch: "main", indexedAt: now },
        },
      ],
      files: [],
      readableFullNames: [],
    });
    try {
      await getSymbolReferencesForUser(
        "user_1",
        { repo: "acme/secret", symbol: "boot" },
        unauthDeps,
      );
      assert.fail("Expected 404 ServiceError");
    } catch (err) {
      const httpRes = toHttpErrorResponse(err);
      assert.equal(httpRes.status, 404);
    }
  });
});
