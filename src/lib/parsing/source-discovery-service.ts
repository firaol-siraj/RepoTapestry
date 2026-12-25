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
import { throwIfAborted } from "@/lib/services/errors";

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
    | "max_entries_reached"
    | "max_depth_reached"
    | "total_bytes_limit_reached"
    | "unreadable";
}

export type SourceDiscoveryTruncationReason =
  | "max_files_reached"
  | "max_entries_reached"
  | "max_depth_reached"
  | "max_total_bytes_reached";

export interface SourceDiscoveryProgress {
  readonly discoveredFiles: number;
  readonly skippedFiles: number;
  readonly totalBytes: number;
}

export interface SourceDiscoveryRuntimeOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: SourceDiscoveryProgress) => void;
}

export interface SourceDiscoveryResult {
  readonly files: readonly DiscoveredSourceFile[];
  readonly skippedFiles: readonly SkippedSourceFile[];
  readonly truncated: boolean;
  readonly truncationReason: SourceDiscoveryTruncationReason | null;
  readonly totalBytes: number;
  readonly skippedFileCount: number;
  readonly skippedFilesOmittedCount: number;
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
  runtimeOptions: SourceDiscoveryRuntimeOptions = {},
): Promise<SourceDiscoveryResult> {
  const signal = runtimeOptions.signal;
  throwIfAborted(signal, "Source discovery was cancelled.");

  const options = sourceDiscoveryOptionsSchema.parse(rawOptions);
  const rootRealPath = await fs.realpath(checkoutDir);
  const workspaceExclusions = createWorkspaceExclusionMatcher(options.exclusionPatterns);

  const files: DiscoveredSourceFile[] = [];
  const skippedFiles: SkippedSourceFile[] = [];
  let skippedFileCount = 0;
  let skippedFilesOmittedCount = 0;
  function recordSkipped(skipped: SkippedSourceFile): void {
    skippedFileCount += 1;
    if (skippedFiles.length < 1_000) skippedFiles.push(skipped);
    else skippedFilesOmittedCount += 1;
  }
  let truncated = false;
  let truncationReason: SourceDiscoveryTruncationReason | null = null;
  let totalBytes = 0;
  let entriesVisited = 0;

  async function walk(currentDir: string, depth: number): Promise<void> {
    throwIfAborted(signal, "Source discovery was cancelled.");
    if (truncated) {
      return;
    }
    if (depth > options.maxDepth) {
      truncated = true;
      truncationReason = "max_depth_reached";
      recordSkipped({ relativePath: toPosixRelativePath(rootRealPath, currentDir) || ".", reason: "max_depth_reached" });
      return;
    }

    const entries: import("node:fs").Dirent[] = [];
    let hitEntryLimit = false;
    try {
      const directory = await fs.opendir(currentDir);
      for await (const entry of directory) {
        if (entriesVisited >= options.maxEntries) {
          hitEntryLimit = true;
          break;
        }
        entriesVisited += 1;
        entries.push(entry);
      }
    } catch {
      recordSkipped({
        relativePath: toPosixRelativePath(rootRealPath, currentDir) || ".",
        reason: "unreadable",
      });
      return;
    }

    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

    for (const entry of entries) {
      throwIfAborted(signal, "Source discovery was cancelled.");
      if (truncated) {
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
        recordSkipped({ relativePath: relPath, reason: "symlink" });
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
          recordSkipped({ relativePath: relPath, reason: "unreadable" });
          continue;
        }

        if (!isInsideRoot(rootRealPath, dirRealPath)) {
          recordSkipped({ relativePath: relPath, reason: "path_escape" });
          continue;
        }

        await walk(dirRealPath, depth + 1);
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
        recordSkipped({
          relativePath: relPath,
          reason: "unsupported_extension",
        });
        continue;
      }

      if (files.length >= options.maxFiles) {
        truncated = true;
        truncationReason = "max_files_reached";
        recordSkipped({
          relativePath: relPath,
          reason: "max_files_reached",
        });
        return;
      }

      let fileRealPath: string;
      let stats;
      try {
        fileRealPath = await fs.realpath(fullPath);
        if (!isInsideRoot(rootRealPath, fileRealPath)) {
          recordSkipped({ relativePath: relPath, reason: "path_escape" });
          continue;
        }
        stats = await fs.stat(fileRealPath);
      } catch {
        recordSkipped({ relativePath: relPath, reason: "unreadable" });
        continue;
      }

      if (stats.size > options.maxFileSizeBytes) {
        recordSkipped({ relativePath: relPath, reason: "too_large" });
        continue;
      }

      if (totalBytes + stats.size > options.maxTotalBytes) {
        truncated = true;
        truncationReason = "max_total_bytes_reached";
        recordSkipped({
          relativePath: relPath,
          reason: "total_bytes_limit_reached",
        });
        return;
      }

      let buffer: Buffer;
      try {
        buffer = await fs.readFile(fileRealPath);
      } catch {
        recordSkipped({ relativePath: relPath, reason: "unreadable" });
        continue;
      }

      if (isBinaryBuffer(buffer)) {
        recordSkipped({ relativePath: relPath, reason: "binary_file" });
        continue;
      }

      const content = buffer.toString("utf8");
      const contentHash = createHash("sha256").update(buffer).digest("hex");
      totalBytes += stats.size;

      files.push({
        relativePath: relPath,
        language,
        extension: ext,
        byteSize: stats.size,
        lineCount: countLines(content),
        contentHash,
        content,
      });

      if (files.length % 25 === 0) {
        runtimeOptions.onProgress?.({
          discoveredFiles: files.length,
          skippedFiles: skippedFileCount,
          totalBytes,
        });
      }
    }
    if (hitEntryLimit && !truncated) {
      truncated = true;
      truncationReason = "max_entries_reached";
    }
  }

  await walk(rootRealPath, 0);

  runtimeOptions.onProgress?.({
    discoveredFiles: files.length,
    skippedFiles: skippedFileCount,
    totalBytes,
  });

  return {
    files,
    skippedFiles,
    truncated,
    truncationReason,
    totalBytes,
    skippedFileCount,
    skippedFilesOmittedCount,
  };
}
