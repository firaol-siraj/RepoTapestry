import ignore, { type Ignore } from "ignore";

export const MAX_INDEXED_TEXT_FILE_BYTES = 512 * 1024;

const LOCKFILE_NAMES = [
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "composer.lock",
] as const;

const IGNORED_DIRECTORIES = [
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  "out",
  "coverage",
  ".turbo",
  ".cache",
  ".vercel",
  ".nyc_output",
  "vendor",
] as const;

const BINARY_EXTENSIONS = [
  ".7z", ".avif", ".bmp", ".class", ".dll", ".dylib", ".eot", ".exe",
  ".gif", ".gz", ".ico", ".jpeg", ".jpg", ".mp3", ".mp4", ".otf", ".pdf",
  ".png", ".so", ".tar", ".ttf", ".wasm", ".webp", ".woff", ".woff2", ".zip",
] as const;

const MINIFIED_SUFFIXES = [".min.js", ".min.css", ".bundle.js", ".map"] as const;

const SENSITIVE_DIRECTORIES = [".git", ".ssh", ".aws", ".azure", "secrets", "credentials", "private"] as const;
const SENSITIVE_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".tfstate", ".tfstate.backup"] as const;

export const INDEXING_BUILT_IN_DEFAULTS = {
  ignoredDirectories: IGNORED_DIRECTORIES,
  lockfileNames: LOCKFILE_NAMES,
  binaryExtensions: BINARY_EXTENSIONS,
  minifiedSuffixes: MINIFIED_SUFFIXES,
  maxTextFileBytes: MAX_INDEXED_TEXT_FILE_BYTES,
  alwaysExcludedSensitivePaths: {
    directories: SENSITIVE_DIRECTORIES,
    extensions: SENSITIVE_EXTENSIONS,
    filenamePatterns: [".env*", "*secret*", "*credential*", "id_rsa*", "id_ed25519*"] as const,
  },
} as const;

export interface PatternValidationError {
  readonly line: number;
  readonly reason: string;
}

export function resolveEffectiveIndexingSettings(
  workspace: { readonly skipBuiltIns: boolean; readonly exclusionPatterns: string; readonly autoIndexOnNewCommit: boolean },
  repository: { readonly autoIndexOverride?: boolean | null; readonly exclusionPatternsOverride?: string | null },
): { readonly skipBuiltIns: boolean; readonly exclusionPatterns: string; readonly autoIndexOnNewCommit: boolean } {
  return {
    skipBuiltIns: workspace.skipBuiltIns,
    exclusionPatterns: repository.exclusionPatternsOverride ?? workspace.exclusionPatterns,
    autoIndexOnNewCommit: repository.autoIndexOverride ?? workspace.autoIndexOnNewCommit,
  };
}

export function validateWorkspaceExclusionPatterns(patternText: string): PatternValidationError | null {
  const normalizedText = patternText.replace(/\r?\n$/, "");
  const lines = normalizedText.split(/\r?\n/);
  if (lines.length > 200) return { line: 201, reason: "Use no more than 200 lines." };

  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    const number = index + 1;
    if (rawLine.length > 200) return { line: number, reason: "Keep each line to 200 characters or fewer." };
    if (/[\u0000-\u001f\u007f]/.test(rawLine)) return { line: number, reason: "Control characters are not allowed." };
    if (!line || line.startsWith("#")) continue;
    const pathPart = line.startsWith("!") ? line.slice(1) : line;
    if (pathPart.startsWith("/") || /^[A-Za-z]:[\\/]/.test(pathPart) || pathPart.startsWith("~")) {
      return { line: number, reason: "Absolute paths are not allowed." };
    }
    if (pathPart.split(/[\\/]+/).includes("..")) return { line: number, reason: "Parent-directory segments (`..`) are not allowed." };
  }
  return null;
}

export function parseWorkspaceExclusionPatterns(patternText: string): string[] {
  return patternText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function createMatcher(patterns: readonly string[]): Ignore {
  return ignore().add(patterns);
}

export function matchesWorkspaceExclusionPattern(filePath: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  const normalized = filePath.replaceAll("\\", "/").replace(/^\.\//, "");
  return createMatcher(patterns).ignores(normalized);
}

export function isSecretLookingFilePath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  const base = segments.at(-1) ?? normalized;
  if (segments.some((segment) => SENSITIVE_DIRECTORIES.includes(segment as (typeof SENSITIVE_DIRECTORIES)[number]))) return true;
  return base.startsWith(".env") ||
    /(^|[._-])(secret|credentials?)([._-]|$)/.test(base) ||
    /^(id_rsa|id_ed25519)(\.|$)/.test(base) ||
    SENSITIVE_EXTENSIONS.some((extension) => base.endsWith(extension));
}

export function isBuiltInIndexExcludedPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  const base = segments.at(-1) ?? normalized;
  const extension = base.includes(".") ? `.${base.split(".").at(-1)}` : "";
  return isSecretLookingFilePath(filePath) ||
    segments.some((segment) => IGNORED_DIRECTORIES.includes(segment as (typeof IGNORED_DIRECTORIES)[number])) ||
    LOCKFILE_NAMES.includes(base as (typeof LOCKFILE_NAMES)[number]) ||
    MINIFIED_SUFFIXES.some((suffix) => base.endsWith(suffix)) ||
    BINARY_EXTENSIONS.includes(extension as (typeof BINARY_EXTENSIONS)[number]);
}

export function isBuiltInAiExcludedPath(filePath: string): boolean {
  return isBuiltInIndexExcludedPath(filePath);
}

export function isAiExcludedFile(
  filePath: string,
  byteSize: number,
  workspacePatterns: readonly string[] = [],
  skipBuiltIns = true,
): boolean {
  return byteSize > MAX_INDEXED_TEXT_FILE_BYTES ||
    isSecretLookingFilePath(filePath) ||
    (skipBuiltIns && isBuiltInIndexExcludedPath(filePath)) ||
    matchesWorkspaceExclusionPattern(filePath, workspacePatterns);
}

/** Returns the gitignore matcher so directory walkers can skip excluded trees early. */
export function createWorkspaceExclusionMatcher(patternText: string): Ignore {
  const validationError = validateWorkspaceExclusionPatterns(patternText);
  if (validationError) throw new Error(`Line ${validationError.line}: ${validationError.reason}`);
  return createMatcher(parseWorkspaceExclusionPatterns(patternText));
}
