import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import {
  withTemporaryGitCheckout,
  type GitCheckoutDeps,
} from "@/lib/git/git-checkout-service";
import { extractGitMetadata } from "@/lib/git/git-metadata-service";
import { normalizeParsedGraph } from "@/lib/parsing/graph-normalizer";
import type { ParsedRepositorySnapshot } from "@/lib/parsing/graph-types";
import { discoverSourceFiles, type SourceDiscoveryProgress } from "@/lib/parsing/source-discovery-service";
import { parseTypeScriptFiles, type TypeScriptParserOptions } from "@/lib/parsing/ts-ast-parser";
import { throwIfAborted } from "@/lib/services/errors";
import type {
  GitCheckoutOptions,
  GitCheckoutSource,
  SourceDiscoveryOptions,
} from "@/lib/validation/git-checkout";
import {
  isAiExcludedFile,
  MAX_INDEXED_TEXT_FILE_BYTES,
} from "@/lib/indexing/file-exclusions";

export interface CheckoutAndParseOptions {
  readonly checkout?: Partial<GitCheckoutOptions>;
  readonly discovery?: Partial<SourceDiscoveryOptions>;
  readonly parser?: Partial<TypeScriptParserOptions>;
  readonly deps?: GitCheckoutDeps;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: {
    readonly stage: "cloning" | "checkout_complete" | "discovering" | "parsing" | "persisting";
    readonly discovery?: SourceDiscoveryProgress;
  }) => void;
}

function isEligibleSearchFile(
  filePath: string,
  byteSize: number,
  options: Partial<SourceDiscoveryOptions>,
): boolean {
  const skipBuiltIns = options.skipBuiltIns ?? true;
  const patterns = (options.exclusionPatterns ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return !isAiExcludedFile(filePath, byteSize, patterns, skipBuiltIns);
}

async function readSafeTsconfigAliases(
  checkoutDir: string,
): Promise<Partial<Pick<TypeScriptParserOptions, "baseUrl" | "pathAliases">>> {
  const root = await fs.realpath(checkoutDir);
  const configPath = path.join(root, "tsconfig.json");
  try {
    const stats = await fs.lstat(configPath);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 256 * 1024) return {};
    const configRealPath = await fs.realpath(configPath);
    if (path.dirname(configRealPath) !== root) return {};
    const text = await fs.readFile(configRealPath, "utf8");
    const parsed = ts.parseConfigFileTextToJson(configRealPath, text);
    if (parsed.error || typeof parsed.config !== "object" || parsed.config === null) return {};
    const compilerOptions = parsed.config.compilerOptions;
    if (typeof compilerOptions !== "object" || compilerOptions === null) return {};

    const rawBaseUrl = typeof compilerOptions.baseUrl === "string" ? compilerOptions.baseUrl : ".";
    const absoluteBaseUrl = path.resolve(root, rawBaseUrl);
    const baseRelative = path.relative(root, absoluteBaseUrl);
    if (baseRelative.startsWith("..") || path.isAbsolute(baseRelative)) return {};
    const baseUrl = baseRelative.split(path.sep).join("/") || ".";

    const rawPaths = compilerOptions.paths;
    if (typeof rawPaths !== "object" || rawPaths === null || Array.isArray(rawPaths)) return { baseUrl };
    const pathAliases: Record<string, string[]> = {};
    for (const [pattern, targets] of Object.entries(rawPaths)) {
      if (pattern.length > 256 || !Array.isArray(targets) || targets.length > 32) continue;
      const safeTargets: string[] = [];
      for (const target of targets) {
        if (typeof target !== "string" || target.length > 512 || path.isAbsolute(target)) continue;
        const absoluteTarget = path.resolve(absoluteBaseUrl, target);
        const relativeTarget = path.relative(root, absoluteTarget);
        if (relativeTarget.startsWith("..") || path.isAbsolute(relativeTarget)) continue;
        safeTargets.push(relativeTarget.split(path.sep).join("/") || ".");
      }
      if (safeTargets.length) pathAliases[pattern] = safeTargets;
    }
    return { baseUrl, pathAliases };
  } catch {
    return {};
  }
}

/**
 * Checks out a repository into an isolated temporary directory, extracts Git metadata,
 * discovers supported source files, parses TypeScript/JavaScript ASTs, and returns a
 * normalized in-memory graph snapshot ready for Milestone 4D persistence.
 */
export async function checkoutAndParseRepository(
  source: GitCheckoutSource,
  options: CheckoutAndParseOptions = {},
): Promise<ParsedRepositorySnapshot> {
  const signal = options.signal;
  throwIfAborted(signal, "Repository ingestion was cancelled.");

  return withTemporaryGitCheckout(
    source,
    options.checkout ?? {},
    async ({ checkoutDir, requestedRef }) => {
      throwIfAborted(signal, "Repository ingestion was cancelled.");
      const metadata = await extractGitMetadata(
        checkoutDir,
        requestedRef,
        options.checkout?.timeoutMs,
      );
      throwIfAborted(signal, "Repository ingestion was cancelled.");
      options.onProgress?.({ stage: "discovering" });
      const discovery = await discoverSourceFiles(
        checkoutDir,
        {
          ...options.discovery,
          maxFileSizeBytes: Math.min(options.discovery?.maxFileSizeBytes ?? MAX_INDEXED_TEXT_FILE_BYTES, MAX_INDEXED_TEXT_FILE_BYTES),
        },
        {
          signal,
          onProgress: (progress) =>
            options.onProgress?.({ stage: "discovering", discovery: progress }),
        },
      );
      throwIfAborted(signal, "Repository ingestion was cancelled.");
      options.onProgress?.({ stage: "parsing" });
      const tsconfig = await readSafeTsconfigAliases(checkoutDir);
      const parsed = await parseTypeScriptFiles(discovery.files, { ...tsconfig, ...options.parser, signal });
      throwIfAborted(signal, "Repository ingestion was cancelled.");
      const graph = normalizeParsedGraph(parsed.nodes, parsed.edges);

      const searchFiles = [];
      for (const file of discovery.files) {
        if (isEligibleSearchFile(file.relativePath, file.byteSize, options.discovery ?? {})) {
          searchFiles.push({
            filePath: file.relativePath,
            language: file.language,
            lineCount: file.lineCount,
            byteSize: file.byteSize,
            contentHash: file.contentHash,
            content: file.content,
          });
        }
      }

      return {
        metadata,
        discoveredFileCount: discovery.files.length,
        skippedFiles: discovery.skippedFiles,
        skippedFileCount: discovery.skippedFileCount,
        skippedFilesOmittedCount: discovery.skippedFilesOmittedCount,
        truncated: discovery.truncated,
        truncationReason: discovery.truncationReason,
        diagnostics: parsed.diagnostics,
        diagnosticCount: parsed.diagnostics.length + parsed.diagnosticsOmittedCount,
        diagnosticsOmittedCount: parsed.diagnosticsOmittedCount,
        graph,
        searchFiles,
      };
    },
    options.deps,
    {
      signal,
      onProgress: (event) => options.onProgress?.({ stage: event.stage }),
    },
  );
}
