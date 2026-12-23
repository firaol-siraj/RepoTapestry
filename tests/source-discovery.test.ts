import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { discoverSourceFiles } from "../src/lib/parsing/source-discovery-service";

describe("source-discovery-service", () => {
  it("discovers supported files, ignores generated dirs, skips binary files and symlinks", async () => {
    const rootDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-discovery-"),
    );
    const outsideFile = path.join(os.tmpdir(), `outside-${Date.now()}.ts`);

    try {
      await fs.writeFile(outsideFile, "export const secret = 1;\n");

      await fs.mkdir(path.join(rootDir, "src", "nested"), { recursive: true });
      await fs.mkdir(path.join(rootDir, "node_modules", "pkg"), {
        recursive: true,
      });
      await fs.mkdir(path.join(rootDir, ".git"), { recursive: true });
      await fs.mkdir(path.join(rootDir, "dist"), { recursive: true });
      await fs.mkdir(path.join(rootDir, ".next"), { recursive: true });
      await fs.mkdir(path.join(rootDir, "coverage"), { recursive: true });

      await fs.writeFile(
        path.join(rootDir, "src", "index.ts"),
        "export const hello = 'world';\n",
      );
      await fs.writeFile(
        path.join(rootDir, "src", "nested", "widget.jsx"),
        "export function Widget() { return null; }\n",
      );
      await fs.writeFile(path.join(rootDir, "README.md"), "# Docs\n");
      await fs.writeFile(
        path.join(rootDir, "src", "binary.ts"),
        Buffer.from([0x61, 0x00, 0x62, 0x63]),
      );

      // Files in ignored directories must not be discovered
      await fs.writeFile(
        path.join(rootDir, "node_modules", "pkg", "index.js"),
        "module.exports = {};\n",
      );
      await fs.writeFile(
        path.join(rootDir, "dist", "bundle.js"),
        "console.log(1);\n",
      );
      await fs.writeFile(
        path.join(rootDir, ".next", "server.js"),
        "console.log(2);\n",
      );

      // Symlink escaping root must be skipped
      await fs.symlink(outsideFile, path.join(rootDir, "src", "escape.ts"));

      const result = await discoverSourceFiles(rootDir);

      assert.equal(result.truncated, false);
      assert.deepEqual(
        result.files.map((f) => f.relativePath),
        ["src/index.ts", "src/nested/widget.jsx"],
      );
      assert.equal(result.files[0].language, "typescript");
      assert.equal(result.files[1].language, "javascript");
      assert.ok(result.files[0].contentHash.length === 64);

      assert.ok(
        result.skippedFiles.some(
          (s) => s.relativePath === "src/escape.ts" && s.reason === "symlink",
        ),
      );
      assert.ok(
        result.skippedFiles.some(
          (s) =>
            s.relativePath === "src/binary.ts" && s.reason === "binary_file",
        ),
      );
      assert.ok(
        result.skippedFiles.some(
          (s) =>
            s.relativePath === "README.md" &&
            s.reason === "unsupported_extension",
        ),
      );
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
      await fs.rm(outsideFile, { force: true });
    }
  });

  it("enforces maxFileSizeBytes and maxFiles limits", async () => {
    const rootDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "repotapestry-limits-"),
    );

    try {
      await fs.writeFile(path.join(rootDir, "a.ts"), "export const a = 1;\n");
      await fs.writeFile(path.join(rootDir, "b.ts"), "export const b = 2;\n");
      await fs.writeFile(
        path.join(rootDir, "large.ts"),
        "x".repeat(2048),
      );

      const result = await discoverSourceFiles(rootDir, {
        maxFiles: 1,
        maxFileSizeBytes: 512,
      });

      assert.equal(result.files.length, 1);
      assert.equal(result.files[0].relativePath, "a.ts");
      assert.equal(result.truncated, true);
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });

  it("applies workspace gitignore patterns and keeps secret paths excluded when built-ins are off", async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-patterns-"));
    try {
      await fs.mkdir(path.join(rootDir, "fixtures", "large"), { recursive: true });
      await fs.mkdir(path.join(rootDir, "generated"), { recursive: true });
      await fs.mkdir(path.join(rootDir, "node_modules", "pkg"), { recursive: true });
      await fs.mkdir(path.join(rootDir, "secrets"), { recursive: true });
      await fs.writeFile(path.join(rootDir, "src.ts"), "export const ok = true;\n");
      await fs.writeFile(path.join(rootDir, "fixtures", "large", "sample.ts"), "export const skip = true;\n");
      await fs.writeFile(path.join(rootDir, "generated", "remove.ts"), "export const remove = true;\n");
      await fs.writeFile(path.join(rootDir, "node_modules", "pkg", "keep.ts"), "export const keep = true;\n");
      await fs.writeFile(path.join(rootDir, "secrets", "token.ts"), "export const token = 'never index';\n");

      const result = await discoverSourceFiles(rootDir, {
        skipBuiltIns: false,
        exclusionPatterns: "fixtures/large/\ngenerated/**",
      });
      assert.deepEqual(result.files.map((file) => file.relativePath), ["node_modules/pkg/keep.ts", "src.ts"]);
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });
});
