import "server-only";
import { isIP } from "node:net";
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
  readonly signupRateLimit: {
    readonly emailMax: number;
    readonly ipMax: number;
    readonly windowSeconds: number;
  };
  readonly loginRateLimit: {
    readonly emailMax: number;
    readonly ipMax: number;
    readonly windowSeconds: number;
  };
  readonly authTrustedProxies: readonly string[];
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

export function validateAuthTrustedProxies(value: string | undefined): readonly string[] {
  if (value === undefined || value.trim() === "") return Object.freeze([]);
  const entries = value.split(",").map((entry) => entry.trim());
  if (entries.some((entry) => entry === "")) {
    throw new EnvConfigurationError("Invalid AUTH_TRUSTED_PROXIES: provide comma-separated proxy IP addresses or CIDR ranges.");
  }
  for (const entry of entries) {
    const slash = entry.lastIndexOf("/");
    const address = slash === -1 ? entry : entry.slice(0, slash);
    const family = isIP(address);
    if (!family) {
      throw new EnvConfigurationError("Invalid AUTH_TRUSTED_PROXIES: each entry must be an IPv4 or IPv6 address, optionally with a CIDR prefix.");
    }
    if (slash !== -1) {
      const prefixText = entry.slice(slash + 1);
      if (!/^\d+$/.test(prefixText)) {
        throw new EnvConfigurationError("Invalid AUTH_TRUSTED_PROXIES: CIDR prefixes must be whole numbers.");
      }
      const prefix = Number(prefixText);
      if (prefix < 0 || prefix > (family === 4 ? 32 : 128)) {
        throw new EnvConfigurationError("Invalid AUTH_TRUSTED_PROXIES: CIDR prefix is outside the address range.");
      }
    }
  }
  return Object.freeze([...new Set(entries)]);
}

export function getAuthProxyEnv(): Pick<ServerEnv, "nodeEnv" | "authTrustedProxies"> {
  return Object.freeze({
    nodeEnv: parseNodeEnv(process.env.NODE_ENV),
    authTrustedProxies: validateAuthTrustedProxies(process.env.AUTH_TRUSTED_PROXIES),
  });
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

function validatePositiveIntegerSetting(
  variableName: string,
  value: string | undefined,
  fallback: number,
  maximum: number,
): number {
  const normalized = value?.trim() ?? "";
  if (normalized === "") return fallback;
  if (!/^\d+$/.test(normalized)) {
    throw new EnvConfigurationError(`Invalid ${variableName}: expected a positive integer.`);
  }
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new EnvConfigurationError(`Invalid ${variableName}: expected an integer from 1 to ${maximum}.`);
  }
  return parsed;
}

export function validateSignupRateLimitEnv(
  emailMax: string | undefined,
  ipMax: string | undefined,
  windowSeconds: string | undefined,
): ServerEnv["signupRateLimit"] {
  return Object.freeze({
    emailMax: validatePositiveIntegerSetting("AUTH_SIGNUP_EMAIL_LIMIT", emailMax, 5, 1000),
    ipMax: validatePositiveIntegerSetting("AUTH_SIGNUP_IP_LIMIT", ipMax, 25, 10_000),
    windowSeconds: validatePositiveIntegerSetting("AUTH_SIGNUP_LIMIT_WINDOW_SECONDS", windowSeconds, 60, 86_400),
  });
}

export function validateLoginRateLimitEnv(
  emailMax: string | undefined,
  ipMax: string | undefined,
  windowSeconds: string | undefined,
): ServerEnv["loginRateLimit"] {
  return Object.freeze({
    emailMax: validatePositiveIntegerSetting("AUTH_LOGIN_EMAIL_LIMIT", emailMax, 10, 1000),
    ipMax: validatePositiveIntegerSetting("AUTH_LOGIN_IP_LIMIT", ipMax, 30, 10_000),
    windowSeconds: validatePositiveIntegerSetting("AUTH_LOGIN_LIMIT_WINDOW_SECONDS", windowSeconds, 60, 86_400),
  });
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
    signupRateLimit: validateSignupRateLimitEnv(
      process.env.AUTH_SIGNUP_EMAIL_LIMIT,
      process.env.AUTH_SIGNUP_IP_LIMIT,
      process.env.AUTH_SIGNUP_LIMIT_WINDOW_SECONDS,
    ),
    loginRateLimit: validateLoginRateLimitEnv(
      process.env.AUTH_LOGIN_EMAIL_LIMIT,
      process.env.AUTH_LOGIN_IP_LIMIT,
      process.env.AUTH_LOGIN_LIMIT_WINDOW_SECONDS,
    ),
    authTrustedProxies: validateAuthTrustedProxies(process.env.AUTH_TRUSTED_PROXIES),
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
