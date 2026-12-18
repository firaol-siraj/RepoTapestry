import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isAiExcludedFile,
  isBuiltInAiExcludedPath,
  isSecretLookingFilePath,
  matchesWorkspaceExclusionPattern,
  MAX_INDEXED_TEXT_FILE_BYTES,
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
});
