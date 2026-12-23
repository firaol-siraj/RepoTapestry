import "server-only";
import { getServerEnv } from "@/lib/env";
import { resolveAuthClientIp } from "@/lib/auth/client-ip";
import {
  AuthRateLimitStoreUnavailableError,
} from "@/lib/auth/signup-limiter";
import { ServiceError } from "@/lib/services/errors";

type EmailChangeLimiter = (email: string | null, ipAddress: string) => Promise<boolean>;

/**
 * Apply the same Better Auth IP resolution and durable limiter used by auth
 * hooks to a BFF route. These endpoints call Better Auth's server API methods,
 * which do not carry an original request into its hooks, so enforcement must
 * happen at the public BFF boundary.
 */
export async function enforceEmailChangeRateLimit(
  request: Request,
  email: string,
  consume: EmailChangeLimiter,
): Promise<void> {
  const env = getServerEnv();
  const ipAddress = resolveAuthClientIp(request.headers, env);
  if (!ipAddress) {
    throw new ServiceError("SERVICE_UNAVAILABLE", 503, "Email change is temporarily unavailable. Try again shortly.");
  }

  try {
    if (!await consume(email, ipAddress)) {
      throw new ServiceError("RATE_LIMITED", 429, "Too many attempts. Try again in a few minutes.");
    }
  } catch (error) {
    if (error instanceof AuthRateLimitStoreUnavailableError) {
      throw new ServiceError("SERVICE_UNAVAILABLE", 503, "Email change is temporarily unavailable. Try again shortly.");
    }
    throw error;
  }
}
