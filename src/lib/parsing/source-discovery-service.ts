import "server-only";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  sourceDiscoveryOptionsSchema,
  type SourceDiscoveryOptions,
} from "@/lib/validation/git-checkout";
import {
  createWorkspaceExclusionMatcher,
  isBuiltInIndexExcludedPath,
  isSecretLookingFilePath,
} from "@/lib/indexing/file-exclusions";

export type SupportedSourceLanguage = "typescript" | "javascript";

export interface DiscoveredSourceFile {
  readonly relativePath: string;
  readonly language: SupportedSourceLanguage;
  readonly extension: string;
  readonly byteSize: number;
  readonly lineCount: number;
  readonly contentHash: string;
  readonly content: string;
}

export interface SkippedSourceFile {
  readonly relativePath: string;
  readonly reason:
    | "symlink"
    | "path_escape"
    | "unsupported_extension"
    | "too_large"
    | "binary_file"
    | "max_files_reached"
    | "unreadable";
}

export interface SourceDiscoveryResult {
  readonly files: readonly DiscoveredSourceFile[];
  readonly skippedFiles: readonly SkippedSourceFile[];
  readonly truncated: boolean;
}

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, SupportedSourceLanguage>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
};

function toPosixRelativePath(rootDir: string, targetPath: string): string {
  const rel = path.relative(rootDir, targetPath);
  return rel.split(path.sep).join("/");
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = path.relative(rootRealPath, candidateRealPath);
  return (
    rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
  );
}

function isBinaryBuffer(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLength; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

function countLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  return content.split(/\r?\n/).length;
}

/**
 * Recursively discovers supported source files inside `checkoutDir` while
 * enforcing path-containment, symlink safety, binary detection, and size/count limits.
 */
export async function discoverSourceFiles(
  checkoutDir: string,
  rawOptions: Partial<SourceDiscoveryOptions> = {},
): Promise<SourceDiscoveryResult> {
  const options = sourceDiscoveryOptionsSchema.parse(rawOptions);
  const rootRealPath = await fs.realpath(checkoutDir);
  const workspaceExclusions = createWorkspaceExclusionMatcher(options.exclusionPatterns);

  const files: DiscoveredSourceFile[] = [];
  const skippedFiles: SkippedSourceFile[] = [];
  let truncated = false;

  async function walk(currentDir: string): Promise<void> {
    if (files.length >= options.maxFiles) {
      truncated = true;
      return;
    }

    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      skippedFiles.push({
        relativePath: toPosixRelativePath(rootRealPath, currentDir) || ".",
        reason: "unreadable",
      });
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (files.length >= options.maxFiles) {
        truncated = true;
        return;
      }

      const fullPath = path.join(currentDir, entry.name);
      const relPath = toPosixRelativePath(rootRealPath, fullPath);

      // Secret-looking paths are never indexed, even when optional built-in
      // exclusions are disabled. Workspace patterns use vetted gitignore rules.
      if (isSecretLookingFilePath(relPath) || workspaceExclusions.ignores(entry.isDirectory() ? `${relPath}/` : relPath)) {
        continue;
      }

      if (entry.isSymbolicLink()) {
        skippedFiles.push({ relativePath: relPath, reason: "symlink" });
        continue;
      }

      if (entry.isDirectory()) {
        if (options.skipBuiltIns && isBuiltInIndexExcludedPath(relPath)) {
          continue;
        }

        let dirRealPath: string;
        try {
          dirRealPath = await fs.realpath(fullPath);
        } catch {
          skippedFiles.push({ relativePath: relPath, reason: "unreadable" });
          continue;
        }

        if (!isInsideRoot(rootRealPath, dirRealPath)) {
          skippedFiles.push({ relativePath: relPath, reason: "path_escape" });
          continue;
        }

        await walk(dirRealPath);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (options.skipBuiltIns && isBuiltInIndexExcludedPath(relPath)) {
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      const language = EXTENSION_TO_LANGUAGE[ext];
      if (!language) {
        skippedFiles.push({
          relativePath: relPath,
          reason: "unsupported_extension",
        });
        continue;
      }

      let fileRealPath: string;
      let stats;
      try {
        fileRealPath = await fs.realpath(fullPath);
        if (!isInsideRoot(rootRealPath, fileRealPath)) {
          skippedFiles.push({ relativePath: relPath, reason: "path_escape" });
          continue;
        }
        stats = await fs.stat(fileRealPath);
      } catch {
        skippedFiles.push({ relativePath: relPath, reason: "unreadable" });
        continue;
      }

      if (stats.size > options.maxFileSizeBytes) {
        skippedFiles.push({ relativePath: relPath, reason: "too_large" });
        continue;
      }

      let buffer: Buffer;
      try {
        buffer = await fs.readFile(fileRealPath);
      } catch {
        skippedFiles.push({ relativePath: relPath, reason: "unreadable" });
        continue;
      }

      if (isBinaryBuffer(buffer)) {
        skippedFiles.push({ relativePath: relPath, reason: "binary_file" });
        continue;
      }

      const content = buffer.toString("utf8");
      const contentHash = createHash("sha256").update(buffer).digest("hex");

      files.push({
        relativePath: relPath,
        language,
        extension: ext,
        byteSize: stats.size,
        lineCount: countLines(content),
        contentHash,
        content,
      });
    }
  }

  await walk(rootRealPath);

  return {
    files,
    skippedFiles,
    truncated,
  };
}
