export const MAX_INDEXED_TEXT_FILE_BYTES = 512 * 1024;

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "composer.lock",
]);

const IGNORED_DIRECTORIES = new Set([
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
]);

export function isSecretLookingFilePath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  const base = segments.at(-1) ?? normalized;
  const sensitiveDirectories = new Set([
    ".git", ".ssh", ".aws", ".azure", "secrets", "credentials", "private",
  ]);
  if (segments.some((segment) => sensitiveDirectories.has(segment))) return true;
  return base.startsWith(".env") ||
    /(^|[._-])(secret|credentials?)([._-]|$)/.test(base) ||
    /^(id_rsa|id_ed25519)(\.|$)/.test(base) ||
    /\.(pem|key|p12|pfx|keystore|jks|tfstate|tfstate\.backup)$/.test(base);
}

function escapeRegex(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

function globRegex(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]!;
    if (character === "*" && pattern[index + 1] === "*") {
      source += ".*";
      index += 1;
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += escapeRegex(character);
    }
  }
  return new RegExp(`^${source}$`, "i");
}

/** Matches positive .gitignore-style globs. Negation cannot override built-in safety rules. */
export function matchesWorkspaceExclusionPattern(
  filePath: string,
  patterns: readonly string[],
): boolean {
  const normalizedPath = filePath.replaceAll("\\", "/").replace(/^\.\//, "");
  const segments = normalizedPath.split("/");
  for (const rawPattern of patterns) {
    let pattern = rawPattern.trim().replaceAll("\\", "/");
    if (!pattern || pattern.startsWith("#") || pattern.startsWith("!")) continue;
    pattern = pattern.replace(/^\/+/, "");
    if (pattern.endsWith("/")) pattern += "**";
    if (pattern.includes("/")) {
      if (globRegex(pattern).test(normalizedPath)) return true;
    } else {
      const matcher = globRegex(pattern);
      if (segments.some((segment) => matcher.test(segment))) return true;
    }
  }
  return false;
}

export function isBuiltInAiExcludedPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  const base = segments.at(-1) ?? normalized;
  return isSecretLookingFilePath(filePath) ||
    segments.some((segment) => IGNORED_DIRECTORIES.has(segment)) ||
    LOCKFILE_NAMES.has(base) ||
    base.endsWith(".min.js") ||
    base.endsWith(".min.css") ||
    base.endsWith(".bundle.js") ||
    base.endsWith(".map");
}

export function isAiExcludedFile(
  filePath: string,
  byteSize: number,
  workspacePatterns: readonly string[] = [],
): boolean {
  return byteSize > MAX_INDEXED_TEXT_FILE_BYTES ||
    isBuiltInAiExcludedPath(filePath) ||
    matchesWorkspaceExclusionPattern(filePath, workspacePatterns);
}
