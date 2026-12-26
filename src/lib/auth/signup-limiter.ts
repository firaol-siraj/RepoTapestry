import "server-only";
import { createHmac } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { getServerEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";

export interface AuthRateLimitConfiguration {
  readonly emailMax: number;
  readonly ipMax: number;
  readonly windowSeconds: number;
}

/** Kept as an alias for signup call sites while both flows share the store. */
export type SignupRateLimitConfiguration = AuthRateLimitConfiguration;

export type AuthRateLimitScope =
  | "signup"
  | "login"
  | "password-reset-request"
  | "password-reset-submit"
  | "email-change-request"
  | "email-change-submit";

export interface SignupRateLimitStore {
  increment(keys: readonly string[], now: Date, windowSeconds: number): Promise<readonly number[]>;
}

export class AuthRateLimitStoreUnavailableError extends Error {
  constructor() {
    super("The shared authentication rate-limit store is unavailable.");
    this.name = "AuthRateLimitStoreUnavailableError";
  }
}

/** Backwards-compatible name for existing signup-only callers. */
export { AuthRateLimitStoreUnavailableError as SignupRateLimitStoreUnavailableError };

/**
 * Creates a limiter backed by a shared counter store. Supplying the same store
 * to separate limiter instances gives them the same durable email/IP buckets.
 */
export function createAuthRateLimiter(
  store: SignupRateLimitStore,
  secret: string,
  scope: AuthRateLimitScope,
  configuration: AuthRateLimitConfiguration,
  clock: () => Date = () => new Date(),
): (email: string | null, ipAddress: string) => Promise<boolean> {
  const digest = (keyScope: "email" | "ip", value: string) =>
    createHmac("sha256", secret)
      .update(`${scope}\0${keyScope}\0${value.trim().toLowerCase()}`)
      .digest("hex");

  return async (email, ipAddress) => {
    const normalizedEmail = email?.trim().toLowerCase() ?? "";
    const normalizedIp = ipAddress.trim();
    if (!normalizedIp) {
      throw new AuthRateLimitStoreUnavailableError();
    }

    try {
      const keys = [
        ...(normalizedEmail ? [`${scope}:email:${digest("email", normalizedEmail)}`] : []),
        `${scope}:ip:${digest("ip", normalizedIp)}`,
      ];
      const counts = await store.increment(
        keys,
        clock(),
        configuration.windowSeconds,
      );
      if (counts.length !== keys.length || counts.some((count) => !Number.isSafeInteger(count) || count < 1)) {
        throw new Error("Invalid authentication rate-limit store response.");
      }
      const emailCount = normalizedEmail ? counts[0] : null;
      const ipCount = counts[counts.length - 1];
      return (emailCount === null || emailCount <= configuration.emailMax) && ipCount <= configuration.ipMax;
    } catch {
      // Authentication must fail closed if shared rate-limit state cannot be read or written.
      throw new AuthRateLimitStoreUnavailableError();
    }
  };
}

export function createAuthSignupLimiter(
  store: SignupRateLimitStore,
  secret: string,
  configuration: SignupRateLimitConfiguration,
  clock: () => Date = () => new Date(),
): (email: string, ipAddress: string) => Promise<boolean> {
  return createAuthRateLimiter(store, secret, "signup", configuration, clock);
}

export function createAuthLoginLimiter(
  store: SignupRateLimitStore,
  secret: string,
  configuration: AuthRateLimitConfiguration,
  clock: () => Date = () => new Date(),
): (email: string | null, ipAddress: string) => Promise<boolean> {
  return createAuthRateLimiter(store, secret, "login", configuration, clock);
}

function fixedLimiter(scope: AuthRateLimitScope, emailMax: number, ipMax: number) {
  return (email: string | null, ipAddress: string) => createAuthRateLimiter(
    signupRateLimitStore,
    getServerEnv().betterAuthSecret,
    scope,
    { emailMax, ipMax, windowSeconds: 60 },
  )(email, ipAddress);
}

/** Shared, short-window limits for password reset requests and token guesses. */
export const consumeAuthPasswordResetRequestLimits = fixedLimiter("password-reset-request", 5, 25);
export const consumeAuthPasswordResetSubmitLimits = fixedLimiter("password-reset-submit", 10, 30);
export const consumeAuthEmailChangeRequestLimits = fixedLimiter("email-change-request", 3, 10);
export const consumeAuthEmailChangeSubmitLimits = fixedLimiter("email-change-submit", 10, 30);

/**
 * Uses atomic PostgreSQL upserts so independent application processes share
 * counters and cannot race past a limit. Only HMAC digests are persisted.
 */
export function createPostgresSignupRateLimitStore(
  database: Pick<PrismaClient, "$transaction">,
): SignupRateLimitStore {
  return {
    async increment(keys, now, windowSeconds) {
      const windowStart = new Date(now.getTime() - windowSeconds * 1000);
      const expiresAt = new Date(now.getTime() + windowSeconds * 1000);

      return database.$transaction(async (transaction) => {
        // Bound cleanup work while removing expired opaque keys over time.
        await transaction.$executeRaw`
          WITH expired AS (
            SELECT "key" FROM "AuthSignupRateLimit"
            WHERE "expiresAt" <= ${now}
            ORDER BY "expiresAt"
            LIMIT 100
          )
          DELETE FROM "AuthSignupRateLimit"
          WHERE "key" IN (SELECT "key" FROM expired)
            AND "expiresAt" <= ${now}
        `;

        const counts: number[] = [];
        for (const key of keys) {
          const rows = await transaction.$queryRaw<Array<{ count: number }>>`
            INSERT INTO "AuthSignupRateLimit" ("key", "count", "windowStartedAt", "expiresAt")
            VALUES (${key}, 1, ${now}, ${expiresAt})
            ON CONFLICT ("key") DO UPDATE SET
              "count" = CASE
                WHEN "AuthSignupRateLimit"."windowStartedAt" <= ${windowStart} THEN 1
                ELSE LEAST("AuthSignupRateLimit"."count" + 1, 2147483647)
              END,
              "windowStartedAt" = CASE
                WHEN "AuthSignupRateLimit"."windowStartedAt" <= ${windowStart} THEN ${now}
                ELSE "AuthSignupRateLimit"."windowStartedAt"
              END,
              "expiresAt" = CASE
                WHEN "AuthSignupRateLimit"."windowStartedAt" <= ${windowStart} THEN ${expiresAt}
                ELSE "AuthSignupRateLimit"."expiresAt"
              END
            RETURNING "count"
          `;
          if (rows.length !== 1) throw new Error("Signup rate-limit counter was not returned.");
          counts.push(rows[0].count);
        }
        return counts;
      }, {
        maxWait: 10_000,
        timeout: 15_000,
      });
    },
  };
}

const signupRateLimitStore = createPostgresSignupRateLimitStore(prisma);

export async function consumeAuthSignupLimits(email: string, ipAddress: string): Promise<boolean> {
  const env = getServerEnv();
  return createAuthSignupLimiter(
    signupRateLimitStore,
    env.betterAuthSecret,
    env.signupRateLimit,
  )(email, ipAddress);
}

export async function consumeAuthLoginLimits(email: string | null, ipAddress: string): Promise<boolean> {
  const env = getServerEnv();
  return createAuthLoginLimiter(
    signupRateLimitStore,
    env.betterAuthSecret,
    env.loginRateLimit,
  )(email, ipAddress);
}
