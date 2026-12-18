import "server-only";
import { ServiceError } from "@/lib/services/errors";

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

/**
 * Simple in-memory per-user sliding-window rate limiter.
 */
export function enforceUserRateLimit(
  userId: string,
  bucketKey: string,
  maxRequests = 60,
  windowMs = 60_000,
  message = "Too many requests. Please wait a moment and try again.",
): void {
  const key = `${userId}:${bucketKey}`;
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }

  if (existing.count >= maxRequests) {
    throw new ServiceError(
      "RATE_LIMITED",
      429,
      message,
    );
  }

  existing.count += 1;
}
