import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isAiExcludedFile,
  isBuiltInAiExcludedPath,
  isSecretLookingFilePath,
  matchesWorkspaceExclusionPattern,
  MAX_INDEXED_TEXT_FILE_BYTES,
  INDEXING_BUILT_IN_DEFAULTS,
  validateWorkspaceExclusionPatterns,
} from "../src/lib/indexing/file-exclusions";

describe("AI retrieval file exclusions", () => {
  it("uses the same 512 KB text-file ceiling at the exact boundary", () => {
    assert.equal(MAX_INDEXED_TEXT_FILE_BYTES, 512 * 1024);
    assert.equal(isAiExcludedFile("src/service.ts", MAX_INDEXED_TEXT_FILE_BYTES), false);
    assert.equal(isAiExcludedFile("src/service.ts", MAX_INDEXED_TEXT_FILE_BYTES + 1), true);
  });

  it("excludes secret-looking files and built-in generated or vendor paths", () => {
    for (const path of [".env", ".env.production", "config/credentials.json", "certs/private.key", "src/.ssh/id_ed25519", "vendor/pkg/source.ts", "dist/app.js", "pnpm-lock.yaml"]) {
      assert.equal(isBuiltInAiExcludedPath(path), true, path);
      assert.equal(isAiExcludedFile(path, 10), true, path);
    }
    assert.equal(isSecretLookingFilePath("src/refund.ts"), false);
  });

  it("matches workspace globs and does not let negation override built-in rules", () => {
    assert.equal(matchesWorkspaceExclusionPattern("src/__snapshots__/test.ts", ["**/__snapshots__/**"]), true);
    assert.equal(matchesWorkspaceExclusionPattern("src/client.generated.ts", ["*.generated.ts"]), true);
    assert.equal(matchesWorkspaceExclusionPattern("fixtures/large/input.json", ["fixtures/large/**"]), true);
    assert.equal(isAiExcludedFile(".env", 10, ["!.env"]), true);
  });

  it("honors gitignore directory and negation rules", () => {
    assert.equal(matchesWorkspaceExclusionPattern("cache/result.ts", ["cache/"]), true);
    assert.equal(matchesWorkspaceExclusionPattern("src/drop.ts", ["*.ts", "!src/keep.ts"]), true);
    assert.equal(matchesWorkspaceExclusionPattern("src/keep.ts", ["*.ts", "!src/keep.ts"]), false);
    assert.equal(matchesWorkspaceExclusionPattern("packages/a/generated/file.js", ["**/generated/**"]), true);
  });

  it("validates unsafe and oversized patterns with a one-based line number", () => {
    assert.deepEqual(validateWorkspaceExclusionPatterns("src/*.ts\n../secrets/**"), {
      line: 2,
      reason: "Parent-directory segments (`..`) are not allowed.",
    });
    assert.equal(validateWorkspaceExclusionPatterns("C:\\private\\**")?.line, 1);
    assert.equal(validateWorkspaceExclusionPatterns("a\u0001b")?.line, 1);
    assert.equal(validateWorkspaceExclusionPatterns("x".repeat(201))?.line, 1);
    assert.equal(validateWorkspaceExclusionPatterns(Array.from({ length: 201 }, () => "# ok").join("\n"))?.line, 201);
    assert.equal(validateWorkspaceExclusionPatterns("# comment\n**/*.generated.ts"), null);
  });

  it("exposes the exact defaults consumed by index-time exclusion", () => {
    assert.equal(INDEXING_BUILT_IN_DEFAULTS.maxTextFileBytes, MAX_INDEXED_TEXT_FILE_BYTES);
    for (const directory of INDEXING_BUILT_IN_DEFAULTS.ignoredDirectories) {
      assert.equal(isBuiltInAiExcludedPath(`${directory}/example.ts`), true, directory);
    }
    for (const lockfile of INDEXING_BUILT_IN_DEFAULTS.lockfileNames) {
      assert.equal(isBuiltInAiExcludedPath(lockfile), true, lockfile);
    }
  });

  it("keeps secret-looking paths excluded when optional built-ins are disabled", () => {
    assert.equal(isAiExcludedFile("config/secrets/token.json", 10, [], false), true);
    assert.equal(isAiExcludedFile("src/normal.ts", 10, [], false), false);
  });
});
