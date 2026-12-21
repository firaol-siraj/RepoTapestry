import "server-only";
import path from "node:path";

export type NodeEnvironment = "development" | "test" | "production";

export interface GitHubOAuthEnv {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface ServerEnv {
  readonly nodeEnv: NodeEnvironment;
  readonly databaseUrl: string;
  readonly betterAuthSecret: string;
  readonly betterAuthUrl: string;
  readonly appUrl: string;
  readonly githubOAuth: GitHubOAuthEnv | null;
  readonly snapshotStorageDir: string;
  readonly email: { readonly resendApiKey: string; readonly from: string } | null;
}

export interface PublicEnv {
  readonly nodeEnv: NodeEnvironment;
}

export class EnvConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvConfigurationError";
  }
}

function parseNodeEnv(value: string | undefined): NodeEnvironment {
  if (value === undefined || value === "") {
    return "development";
  }

  if (value === "development" || value === "test" || value === "production") {
    return value;
  }

  throw new EnvConfigurationError(
    `Invalid NODE_ENV value. Expected "development", "test", or "production".`,
  );
}

export function validateDatabaseUrl(value: string | undefined): string {
  if (value === undefined || value.trim() === "") {
    throw new EnvConfigurationError(
      "Missing required environment variable DATABASE_URL. Set DATABASE_URL in .env using format postgresql://USER:PASSWORD@HOST:PORT/DATABASE.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new EnvConfigurationError(
      "Invalid DATABASE_URL format. Expected a valid PostgreSQL connection URL (postgresql://USER:PASSWORD@HOST:PORT/DATABASE) with any special password characters URL-encoded.",
    );
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new EnvConfigurationError(
      "Invalid DATABASE_URL protocol. Expected postgresql:// or postgres://.",
    );
  }

  if (!parsed.hostname) {
    throw new EnvConfigurationError(
      "Invalid DATABASE_URL: missing database host.",
    );
  }

  if (!parsed.pathname || parsed.pathname === "/") {
    throw new EnvConfigurationError(
      "Invalid DATABASE_URL: missing database name in URL path.",
    );
  }

  return value;
}

export function validateBetterAuthSecret(value: string | undefined): string {
  if (value === undefined || value.trim() === "") {
    throw new EnvConfigurationError(
      "Missing required environment variable BETTER_AUTH_SECRET. Set a high-entropy secret of at least 32 characters in .env.",
    );
  }

  if (value.trim().length < 32) {
    throw new EnvConfigurationError(
      "Invalid BETTER_AUTH_SECRET: must be at least 32 characters long.",
    );
  }

  return value;
}

export function validateBetterAuthUrl(value: string | undefined): string {
  if (value === undefined || value.trim() === "") {
    throw new EnvConfigurationError(
      "Missing required environment variable BETTER_AUTH_URL. Set BETTER_AUTH_URL in .env (for example http://localhost:3000).",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new EnvConfigurationError(
      "Invalid BETTER_AUTH_URL format. Expected a valid http:// or https:// URL.",
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new EnvConfigurationError(
      "Invalid BETTER_AUTH_URL protocol. Expected http:// or https://.",
    );
  }

  if (!parsed.hostname) {
    throw new EnvConfigurationError(
      "Invalid BETTER_AUTH_URL: missing hostname.",
    );
  }

  return value.replace(/\/+$/, "");
}

export function validateAppUrl(value: string | undefined, fallback: string): string {
  const normalized = value?.trim() ?? "";
  if (normalized === "") return fallback;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new EnvConfigurationError("Invalid APP_URL format. Expected a valid http:// or https:// URL.");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new EnvConfigurationError("Invalid APP_URL. Expected a valid http:// or https:// URL with a hostname.");
  }
  return normalized.replace(/\/+$/, "");
}

export function validateGitHubOAuthEnv(
  clientId: string | undefined,
  clientSecret: string | undefined,
): GitHubOAuthEnv | null {
  const normalizedId = clientId?.trim() ?? "";
  const normalizedSecret = clientSecret?.trim() ?? "";

  if (normalizedId === "" && normalizedSecret === "") {
    return null;
  }

  if (normalizedId === "" || normalizedSecret === "") {
    throw new EnvConfigurationError(
      "Incomplete GitHub OAuth configuration: both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set together.",
    );
  }

  if (/\s/.test(normalizedId) || /\s/.test(normalizedSecret)) {
    throw new EnvConfigurationError(
      "Invalid GitHub OAuth credentials: GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must not contain whitespace.",
    );
  }

  return {
    clientId: normalizedId,
    clientSecret: normalizedSecret,
  };
}

export function validateSnapshotStorageDir(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") {
    return path.resolve(process.cwd(), ".data", "snapshots");
  }

  if (trimmed.includes("\0")) {
    throw new EnvConfigurationError(
      "Invalid SNAPSHOT_STORAGE_DIR: path must not contain null bytes.",
    );
  }

  return path.resolve(trimmed);
}

export function validateEmailEnv(
  resendApiKey: string | undefined,
  emailFrom: string | undefined,
): ServerEnv["email"] {
  const key = resendApiKey?.trim() ?? "";
  const from = emailFrom?.trim() ?? "";
  if (!key && !from) return null;
  if (!key || !from) {
    throw new EnvConfigurationError(
      "Incomplete email configuration: set both RESEND_API_KEY and EMAIL_FROM, or leave both unset.",
    );
  }
  if (/[\r\n]/.test(from) || from.length > 254) {
    throw new EnvConfigurationError("Invalid EMAIL_FROM address.");
  }
  return Object.freeze({ resendApiKey: key, from });
}

let cachedServerEnv: ServerEnv | undefined;

/**
 * Validates and returns full server-only environment configuration.
 * Never call from browser/client components.
 */
export function getServerEnv(): ServerEnv {
  if (typeof window !== "undefined") {
    throw new EnvConfigurationError(
      "Server environment configuration cannot be accessed in browser code.",
    );
  }

  if (cachedServerEnv) {
    return cachedServerEnv;
  }

  const betterAuthUrl = validateBetterAuthUrl(process.env.BETTER_AUTH_URL);
  cachedServerEnv = Object.freeze({
    nodeEnv: parseNodeEnv(process.env.NODE_ENV),
    databaseUrl: validateDatabaseUrl(process.env.DATABASE_URL),
    betterAuthSecret: validateBetterAuthSecret(process.env.BETTER_AUTH_SECRET),
    betterAuthUrl,
    appUrl: validateAppUrl(process.env.APP_URL, betterAuthUrl),
    githubOAuth: validateGitHubOAuthEnv(
      process.env.GITHUB_CLIENT_ID,
      process.env.GITHUB_CLIENT_SECRET,
    ),
    snapshotStorageDir: validateSnapshotStorageDir(
      process.env.SNAPSHOT_STORAGE_DIR,
    ),
    email: validateEmailEnv(process.env.RESEND_API_KEY, process.env.EMAIL_FROM),
  });

  return cachedServerEnv;
}

/**
 * Validates only snapshot storage configuration for isolated storage contexts.
 */
export function getSnapshotStorageEnv(): {
  readonly snapshotStorageDir: string;
} {
  if (typeof window !== "undefined") {
    throw new EnvConfigurationError(
      "Server environment configuration cannot be accessed in browser code.",
    );
  }

  return {
    snapshotStorageDir: validateSnapshotStorageDir(
      process.env.SNAPSHOT_STORAGE_DIR,
    ),
  };
}

/**
 * Validates only database configuration for database-only contexts (e.g., health check)
 * without requiring auth secrets when only DB connectivity is checked.
 */
export function getDatabaseEnv(): {
  readonly nodeEnv: NodeEnvironment;
  readonly databaseUrl: string;
} {
  if (typeof window !== "undefined") {
    throw new EnvConfigurationError(
      "Server environment configuration cannot be accessed in browser code.",
    );
  }

  return {
    nodeEnv: parseNodeEnv(process.env.NODE_ENV),
    databaseUrl: validateDatabaseUrl(process.env.DATABASE_URL),
  };
}

/**
 * Safe public environment configuration that may be read in client or server code.
 */
export const publicEnv: PublicEnv = Object.freeze({
  nodeEnv: parseNodeEnv(process.env.NODE_ENV),
});
