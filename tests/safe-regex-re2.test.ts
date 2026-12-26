import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RE2JS } from "re2js";
import {
  compileRe2Regex,
  DEFAULT_MAX_LINE_MATCHES,
  findRe2MatchRanges,
  MAX_REGEX_LENGTH,
  validateSafeRegexPattern,
} from "../src/lib/search/safe-regex";
import {
  buildTrimmedSnippet,
  compileSafeRegex,
  getFilePreviewForUser,
  searchCodeForUser,
} from "../src/lib/services/code-search-service";
import { ServiceError } from "../src/lib/services/errors";
import { clearRepositoryAccessCache } from "../src/lib/services/repository-access-service";
import { buildHighlightedCodeSegments } from "../src/lib/search/syntax";

function createMinimalSearchDeps(fileContent: string, filePath = "src/example.ts") {
  clearRepositoryAccessCache();
  const now = new Date();
  const repo = {
    id: "repo_re2",
    workspaceId: "ws_re2",
    owner: "acme",
    name: "re2-test",
    fullName: "acme/re2-test",
    defaultBranch: "main",
    indexingStatus: "READY",
    contentIndexedAt: now,
    contentCommitSha: "sha_re2",
    currentRevision: { commitSha: "sha_re2", branch: "main", indexedAt: now },
  };
  const files = [
    {
      id: "f_re2",
      repositoryId: "repo_re2",
      commitSha: "sha_re2",
      filePath,
      language: "typescript",
      lineCount: fileContent.split(/\r?\n/).length,
      content: fileContent,
    },
  ];
  return {
    db: {
      workspace: {
        findMany: async () => [
          {
            id: "ws_re2",
            name: "acme-eng",
            slug: "acme-eng",
            createdAt: now,
            updatedAt: now,
            members: [{ role: "MEMBER" }],
            _count: { members: 1, repositories: 1 },
          },
        ],
      },
      repository: {
        findMany: async () => [repo],
      },
      repositoryFile: {
        findMany: async () => files,
        findUnique: async () => files[0],
      },
      graphNode: {
        findMany: async () => [],
      },
      account: {
        findMany: async () => [],
      },
    } as never,
    getAccessToken: async () => "token_re2",
    skipCache: true,
    githubClient: {
      getRepositoryByFullName: async () => ({
        externalId: "1",
        owner: "acme",
        name: "re2-test",
        fullName: "acme/re2-test",
        description: null,
        visibility: "PRIVATE",
        defaultBranch: "main",
        url: "https://github.com/acme/re2-test",
      }),
    } as never,
  };
}

describe("RE2JS linear-time regex engine (FR-08)", () => {
  it("A. Safely compiles and executes previously confirmed ReDoS patterns in bounded time", () => {
    const redosPatterns = [
      "((a|aa)|b)+!",
      "((a|aa)a)+!",
      "(a|\\a)+!",
      "(a|(a))+!",
      "((a|b)|a)+!",
      ".*.*!",
      "(\\w|\\d)+!",
      "([a-z]|a)+!",
      "(a+)+!",
    ];

    const nonMatching = "a".repeat(5_000);
    const matching = "aabaa!";

    for (const pattern of redosPatterns) {
      assert.equal(validateSafeRegexPattern(pattern), null, `Expected valid RE2: ${pattern}`);
      const re = compileRe2Regex(pattern, true);
      assert.ok(re instanceof RE2JS);

      const t0 = Date.now();
      assert.equal(re.test(nonMatching), false);
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 200, `Pattern ${pattern} took ${elapsed}ms on non-matching input`);

      assert.equal(re.test(matching), true, `Match check for ${pattern} on ${matching}`);
    }
  });

  it("B. Handles nested and escaped alternations accurately", () => {
    const reEscaped = compileRe2Regex("(a|\\a)+!", true);
    assert.deepEqual(findRe2MatchRanges("aa!", reEscaped), [[0, 3]]);
    assert.deepEqual(findRe2MatchRanges("bb!", reEscaped), []);

    const reNested = compileRe2Regex("((a|b)|a)+!", true);
    assert.deepEqual(findRe2MatchRanges("xxaba!yy", reNested), [[2, 6]]);

    const reGrouped = compileRe2Regex("(a|(a))+!", true);
    assert.deepEqual(findRe2MatchRanges("aaa!", reGrouped), [[0, 4]]);
  });

  it("C. Handles sequential bounded and unbounded quantifiers", () => {
    const bounded = compileRe2Regex("a{0,100}a{0,100}a{0,100}!", true);
    assert.equal(bounded.test("a".repeat(250) + "!"), true);
    assert.equal(bounded.test("a".repeat(250)), false);

    const unbounded = compileRe2Regex(".*.*!", true);
    assert.deepEqual(findRe2MatchRanges("prefix_value!", unbounded), [[0, 13]]);
    assert.equal(unbounded.test("a".repeat(5_000)), false);

    const charClasses = compileRe2Regex("\\w+\\s+[a-z]+", true);
    assert.deepEqual(findRe2MatchRanges("const value = foo_1 bar", charClasses), [[0, 11], [14, 23]]);
  });

  it("D. Supports non-capturing and named capturing groups", () => {
    const nonCapturing = compileRe2Regex("(?:foo|bar)_\\d+", true);
    assert.deepEqual(findRe2MatchRanges("foo_1 baz bar_22", nonCapturing), [
      [0, 5],
      [10, 16],
    ]);

    const namedJs = compileRe2Regex("(?<kind>foo|bar)_\\d+", true);
    assert.deepEqual(findRe2MatchRanges("bar_7", namedJs), [[0, 5]]);

    const namedRe2 = compileRe2Regex("(?P<kind>foo|bar)_\\d+", true);
    assert.deepEqual(findRe2MatchRanges("foo_9", namedRe2), [[0, 5]]);
  });

  it("E. Preserves case-sensitive and case-insensitive matching", () => {
    const sensitive = compileRe2Regex("VerifyToken", true);
    const insensitive = compileRe2Regex("VerifyToken", false);

    assert.deepEqual(findRe2MatchRanges("verifytoken VerifyToken VERIFYTOKEN", sensitive), [
      [12, 23],
    ]);
    assert.deepEqual(findRe2MatchRanges("verifytoken VerifyToken VERIFYTOKEN", insensitive), [
      [0, 11],
      [12, 23],
      [24, 35],
    ]);
  });

  it("F. Finds multiple matches within a single line up to the per-line cap", () => {
    const re = compileRe2Regex("item_\\d+", true);
    const line = Array.from({ length: 20 }, (_, i) => `item_${i}`).join(" ");
    const ranges = findRe2MatchRanges(line, re);

    assert.equal(ranges.length, DEFAULT_MAX_LINE_MATCHES);
    assert.deepEqual(ranges[0], [0, 6]);
    assert.deepEqual(ranges[1], [7, 13]);
  });

  it("G. Produces accurate match offsets, trimmed snippets, and preview highlighting", async () => {
    const content = [
      "export function verifyWebhookSignature(payload: string) {",
      "  return verifyWebhookSignature.name + ' verifyWebhookSignature';",
      "}",
    ].join("\n");
    const deps = createMinimalSearchDeps(content);

    const searchRes = await searchCodeForUser(
      "user_re2",
      { q: "(?:verify|check)Webhook\\w+", regex: true, caseSensitive: true },
      deps,
    );

    assert.equal(searchRes.totalFiles, 1);
    assert.equal(searchRes.totalMatches, 2);
    const firstMatch = searchRes.groups[0]?.matches[0];
    assert.ok(firstMatch);
    assert.deepEqual(firstMatch.ranges, [[16, 38]]);
    assert.equal(
      firstMatch.snippet.slice(firstMatch.ranges[0]![0], firstMatch.ranges[0]![1]),
      "verifyWebhookSignature",
    );

    const preview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/example.ts",
        q: "(?:verify|check)Webhook\\w+",
        regex: true,
        caseSensitive: true,
      },
      deps,
    );
    assert.deepEqual(preview.matchedLines, [1, 2]);

    const segments = buildHighlightedCodeSegments(firstMatch.snippet, firstMatch.ranges);
    const highlighted = segments.filter((s) => s.isMatch).map((s) => s.text);
    assert.deepEqual(highlighted, ["verifyWebhookSignature"]);

    // UTF-16 offset consistency with surrogate pairs
    const emojiLine = "// 🚀 verifyWebhookSignature done";
    const re = compileRe2Regex("verifyWebhook\\w+", true);
    const emojiRanges = findRe2MatchRanges(emojiLine, re);
    assert.equal(emojiLine.slice(emojiRanges[0]![0], emojiRanges[0]![1]), "verifyWebhookSignature");
    const trimmed = buildTrimmedSnippet(`   ${emojiLine}`, emojiRanges.map(([s, e]) => [s + 3, e + 3]));
    assert.equal(
      trimmed.snippet.slice(trimmed.ranges[0]![0], trimmed.ranges[0]![1]),
      "verifyWebhookSignature",
    );
  });

  it("H. Handles empty matches and zero-length matching without infinite loops or skipped matches", () => {
    const starRe = compileRe2Regex("a*", true);
    // On "aba", "a*" matches [0,1] ("a"), [1,1] (""), [2,3] ("a"), [3,3] ("")
    // Zero-length matches are excluded from highlight ranges, but non-empty matches are not skipped.
    assert.deepEqual(findRe2MatchRanges("aba", starRe), [
      [0, 1],
      [2, 3],
    ]);

    const boundaryOnly = compileRe2Regex("\\b", true);
    assert.deepEqual(findRe2MatchRanges("foo bar", boundaryOnly), []);

    const anchorOnly = compileRe2Regex("^$", true);
    assert.deepEqual(findRe2MatchRanges("", anchorOnly), []);
  });

  it("I. Rejects unsupported syntax and malformed patterns with actionable errors (no native RegExp fallback)", () => {
    const unsupported = [
      { pattern: "(?=foo)bar", matchMsg: /lookaround|perl/i },
      { pattern: "(?!foo)bar", matchMsg: /lookaround|perl/i },
      { pattern: "(?<=foo)bar", matchMsg: /lookaround|perl/i },
      { pattern: "(?<!foo)bar", matchMsg: /lookaround|perl/i },
      { pattern: "(a)\\1", matchMsg: /backreference/i },
      { pattern: "(?<g>a)\\k<g>", matchMsg: /backreference/i },
      { pattern: "[unclosed", matchMsg: /missing closing \]/i },
      { pattern: "(unclosed", matchMsg: /missing closing \)/i },
      { pattern: "a{2000}", matchMsg: /repeat count/i },
      { pattern: "a".repeat(MAX_REGEX_LENGTH + 1), matchMsg: /too long/i },
    ];

    for (const { pattern, matchMsg } of unsupported) {
      const errMsg = validateSafeRegexPattern(pattern);
      assert.ok(errMsg !== null, `Expected error for ${pattern}`);
      assert.match(errMsg, matchMsg, `Actionable message check for ${pattern}`);

      assert.throws(
        () => compileSafeRegex(pattern, false),
        (err: unknown) => err instanceof ServiceError && err.statusCode === 400 && matchMsg.test(err.message),
      );
    }
  });

  it("J. Maintains browser/server validation and matching consistency", () => {
    const patterns = [
      "((a|aa)|b)+!",
      "(?:foo|bar)",
      "\\w+",
      "[a-z]+",
      "(?=lookahead)",
      "(a)\\1",
      "[unclosed",
    ];
    for (const pattern of patterns) {
      const browserValidation = validateSafeRegexPattern(pattern);
      let serverError: string | null = null;
      try {
        compileSafeRegex(pattern, true);
      } catch (err) {
        serverError = err instanceof Error ? err.message : String(err);
      }
      assert.equal(browserValidation, serverError, `Mismatch for pattern: ${pattern}`);
    }
  });

  it("K. Executes adversarial patterns quickly on long non-matching inputs", () => {
    const longInput = "a".repeat(50_000) + "b".repeat(50_000);
    const patterns = [
      "((a|aa)|b)+!",
      "((a|aa)a)+!",
      ".*.*!",
      "a{0,100}a{0,100}a{0,100}!",
    ];

    for (const pattern of patterns) {
      const re = compileSafeRegex(pattern, false);
      const t0 = Date.now();
      assert.equal(re.test(longInput), false);
      assert.deepEqual(findRe2MatchRanges(longInput, re), []);
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 2000, `Expected <2000ms for ${pattern} on 100k chars, got ${elapsed}ms`);
    }
  });

  it("L. Preview strips search qualifiers before regex/text matching and preserves RE2JS limits", async () => {
    const content = [
      "// lang:typescript repo:example path:src/api.ts",
      "export function verifyStripe(sig: string) {",
      "  return checkStripeToken(sig);",
      "}",
      "const ok = verifyStripe('abc');",
    ].join("\n");
    const deps = createMinimalSearchDeps(content, "src/api.ts");

    // 1. lang:typescript verifyStripe
    const langSearch = await searchCodeForUser(
      "user_re2",
      { q: "lang:typescript verifyStripe" },
      deps,
    );
    assert.equal(langSearch.totalFiles, 1);
    assert.deepEqual(
      langSearch.groups[0]?.matches.map((m) => m.line),
      [2, 5],
    );

    const langPreview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/api.ts",
        line: 2,
        q: "lang:typescript verifyStripe",
      },
      deps,
    );
    assert.deepEqual(langPreview.matchedLines, [2, 5]);

    // 2. repo:example path:src/api.ts verifyStripe
    const multiQualifierPreview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/api.ts",
        line: 2,
        q: "repo:example path:src/api.ts verifyStripe",
      },
      deps,
    );
    assert.deepEqual(multiQualifierPreview.matchedLines, [2, 5]);

    // 3. Qualified regex search
    const qualifiedRegexPreview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/api.ts",
        line: 1,
        q: "lang:typescript branch:main (?:verify|check)Stripe\\w*",
        regex: true,
        caseSensitive: true,
      },
      deps,
    );
    assert.deepEqual(qualifiedRegexPreview.matchedLines, [2, 3, 5]);

    // 4. Raw query > 160 chars whose parsed regex term is within MAX_REGEX_LENGTH
    const longQualifiedQuery = `repo:acme/re2-test lang:typescript path:${"sub/".repeat(25)}api.ts branch:feature/checkout-webhook-verification (?:verify|check)Stripe`;
    assert.ok(longQualifiedQuery.length > MAX_REGEX_LENGTH);
    assert.ok(longQualifiedQuery.length <= 300);

    const longQualifiedPreview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/api.ts",
        line: 1,
        q: longQualifiedQuery,
        regex: true,
      },
      deps,
    );
    assert.deepEqual(longQualifiedPreview.matchedLines, [2, 3, 5]);

    // Parsed regex term exceeding MAX_REGEX_LENGTH still rejects with 400
    await assert.rejects(
      () =>
        getFilePreviewForUser(
          "user_re2",
          {
            repo: "acme/re2-test",
            path: "src/api.ts",
            line: 1,
            q: `lang:typescript ${"a".repeat(MAX_REGEX_LENGTH + 1)}`,
            regex: true,
          },
          deps,
        ),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 400,
    );

    // 5. Existing unqualified preview behavior (with and without q)
    const unqualifiedPreview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/api.ts",
        line: 2,
        q: "verifyStripe",
      },
      deps,
    );
    assert.deepEqual(unqualifiedPreview.matchedLines, [2, 5]);

    const noQueryPreview = await getFilePreviewForUser(
      "user_re2",
      {
        repo: "acme/re2-test",
        path: "src/api.ts",
        line: 4,
      },
      deps,
    );
    assert.deepEqual(noQueryPreview.matchedLines, [4]);

    // 6. Invalid regex rejection (both qualified and unqualified, no native RegExp fallback)
    for (const badQuery of ["lang:typescript (?=foo)bar", "(?=foo)bar", "lang:typescript (a)\\1"]) {
      await assert.rejects(
        () =>
          getFilePreviewForUser(
            "user_re2",
            {
              repo: "acme/re2-test",
              path: "src/api.ts",
              line: 1,
              q: badQuery,
              regex: true,
            },
            deps,
          ),
        (err: unknown) => err instanceof ServiceError && err.statusCode === 400,
      );
    }

    // 7. Empty parsed search terms (qualifiers-only or whitespace-only) do not match broadly
    for (const emptyTermQuery of ["lang:typescript repo:acme/re2-test", "   "]) {
      const emptyTermPreview = await getFilePreviewForUser(
        "user_re2",
        {
          repo: "acme/re2-test",
          path: "src/api.ts",
          line: 3,
          q: emptyTermQuery,
          regex: true,
        },
        deps,
      );
      assert.deepEqual(emptyTermPreview.matchedLines, [3]);
    }
  });
});
