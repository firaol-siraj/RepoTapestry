import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { discoverSourceFiles } from "../src/lib/parsing/source-discovery-service";
import { IngestionCancelledError } from "../src/lib/services/errors";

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

  it("enforces maxTotalBytes limit, sets truncationReason, and reports totalBytes", async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-total-bytes-"));
    try {
      await fs.writeFile(path.join(rootDir, "a.ts"), "export const a = '1234567890';\n"); // ~31 bytes
      await fs.writeFile(path.join(rootDir, "b.ts"), "export const b = '1234567890';\n"); // ~31 bytes
      await fs.writeFile(path.join(rootDir, "c.ts"), "export const c = '1234567890';\n");

      const progressEvents: number[] = [];
      const result = await discoverSourceFiles(
        rootDir,
        {
          maxFiles: 100,
          maxTotalBytes: 65,
        },
        {
          onProgress: (progress) => {
            progressEvents.push(progress.discoveredFiles);
          },
        },
      );

      assert.equal(result.files.length, 2);
      assert.equal(result.truncated, true);
      assert.equal(result.truncationReason, "max_total_bytes_reached");
      assert.ok(result.totalBytes <= 65);
      assert.ok(
        result.skippedFiles.some(
          (s) => s.relativePath === "c.ts" && s.reason === "total_bytes_limit_reached",
        ),
      );
      assert.ok(progressEvents.length >= 1);
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });

  it("caps directory entries and nesting depth with bounded skipped-file details", async () => {
    const entryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-entry-cap-"));
    const depthRoot = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-depth-cap-"));
    try {
      for (let index = 0; index < 8; index += 1) {
        await fs.writeFile(path.join(entryRoot, "note-" + index + ".txt"), "unsupported");
      }
      const entryResult = await discoverSourceFiles(entryRoot, { maxEntries: 3 });
      assert.equal(entryResult.truncated, true);
      assert.equal(entryResult.truncationReason, "max_entries_reached");
      assert.equal(entryResult.skippedFileCount, 3);

      const deep = path.join(depthRoot, "one", "two", "three");
      await fs.mkdir(deep, { recursive: true });
      await fs.writeFile(path.join(deep, "source.ts"), "export const deep = true;");
      const depthResult = await discoverSourceFiles(depthRoot, { maxDepth: 1 });
      assert.equal(depthResult.truncated, true);
      assert.equal(depthResult.truncationReason, "max_depth_reached");
      assert.ok(depthResult.skippedFiles.some((file) => file.reason === "max_depth_reached"));
      assert.equal(depthResult.files.length, 0);
    } finally {
      await fs.rm(entryRoot, { recursive: true, force: true });
      await fs.rm(depthRoot, { recursive: true, force: true });
    }
  });

  it("bounds skipped-file detail while preserving the total count", async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-skipped-cap-"));
    try {
      for (let index = 0; index < 1_005; index += 1) {
        await fs.writeFile(path.join(rootDir, "unsupported-" + index + ".txt"), "ignored");
      }
      const result = await discoverSourceFiles(rootDir, { maxEntries: 2_000 });
      assert.equal(result.skippedFileCount, 1_005);
      assert.equal(result.skippedFiles.length, 1_000);
      assert.equal(result.skippedFilesOmittedCount, 5);
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });

  it("discovers all supported TS/JS extensions and skips unsupported languages", async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-extensions-"));
    try {
      const supported = [
        ["a.ts", "typescript"],
        ["b.tsx", "typescript"],
        ["c.mts", "typescript"],
        ["d.cts", "typescript"],
        ["e.js", "javascript"],
        ["f.jsx", "javascript"],
        ["g.mjs", "javascript"],
        ["h.cjs", "javascript"],
      ] as const;
      for (const [name] of supported) {
        await fs.writeFile(path.join(rootDir, name), "export const x = 1;\n");
      }
      await fs.writeFile(path.join(rootDir, "script.py"), "print('hi')\n");
      await fs.writeFile(path.join(rootDir, "main.go"), "package main\n");

      const result = await discoverSourceFiles(rootDir);
      assert.deepEqual(
        result.files.map((f) => [f.relativePath, f.language]),
        supported.map(([name, lang]) => [name, lang]),
      );
      assert.deepEqual(
        result.skippedFiles.map((s) => [s.relativePath, s.reason]),
        [
          ["main.go", "unsupported_extension"],
          ["script.py", "unsupported_extension"],
        ],
      );
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });

  it("propagates cancellation via AbortSignal during source discovery", async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "repotapestry-abort-"));
    const controller = new AbortController();
    controller.abort();
    try {
      await fs.writeFile(path.join(rootDir, "a.ts"), "export const a = 1;\n");
      await assert.rejects(
        () => discoverSourceFiles(rootDir, {}, { signal: controller.signal }),
        (err: unknown) => err instanceof IngestionCancelledError,
      );
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });
});
