import "server-only";
import {
  withTemporaryGitCheckout,
  type GitCheckoutDeps,
} from "@/lib/git/git-checkout-service";
import { extractGitMetadata } from "@/lib/git/git-metadata-service";
import { normalizeParsedGraph } from "@/lib/parsing/graph-normalizer";
import type { ParsedRepositorySnapshot } from "@/lib/parsing/graph-types";
import { discoverSourceFiles } from "@/lib/parsing/source-discovery-service";
import { parseTypeScriptFiles } from "@/lib/parsing/ts-ast-parser";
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
  readonly deps?: GitCheckoutDeps;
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

/**
 * Checks out a repository into an isolated temporary directory, extracts Git metadata,
 * discovers supported source files, parses TypeScript/JavaScript ASTs, and returns a
 * normalized in-memory graph snapshot ready for Milestone 4D persistence.
 */
export async function checkoutAndParseRepository(
  source: GitCheckoutSource,
  options: CheckoutAndParseOptions = {},
): Promise<ParsedRepositorySnapshot> {
  return withTemporaryGitCheckout(
    source,
    options.checkout ?? {},
    async ({ checkoutDir, requestedRef }) => {
      const metadata = await extractGitMetadata(
        checkoutDir,
        requestedRef,
        options.checkout?.timeoutMs,
      );
      const discovery = await discoverSourceFiles(
        checkoutDir,
        {
          ...options.discovery,
          maxFileSizeBytes: Math.min(options.discovery?.maxFileSizeBytes ?? MAX_INDEXED_TEXT_FILE_BYTES, MAX_INDEXED_TEXT_FILE_BYTES),
        },
      );
      const parsed = parseTypeScriptFiles(discovery.files);
      const graph = normalizeParsedGraph(parsed.nodes, parsed.edges);
      const searchFiles = discovery.files
        .filter((file) => isEligibleSearchFile(file.relativePath, file.byteSize, options.discovery ?? {}))
        .map((file) => ({
          filePath: file.relativePath,
          language: file.language,
          lineCount: file.lineCount,
          byteSize: file.byteSize,
          contentHash: file.contentHash,
          content: file.content,
        }));

      return {
        metadata,
        discoveredFileCount: discovery.files.length,
        skippedFiles: discovery.skippedFiles,
        truncated: discovery.truncated,
        diagnostics: parsed.diagnostics,
        graph,
        searchFiles,
      };
    },
    options.deps,
  );
}
