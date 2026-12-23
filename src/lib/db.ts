import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export { prisma };

const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 2_500;

export type DatabaseHealthResult =
  | {
      ok: true;
      latencyMs: number;
    }
  | {
      ok: false;
      latencyMs: number;
      errorCode?: string;
    };

class HealthCheckTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Database health check timed out after ${timeoutMs}ms`);
    this.name = "HealthCheckTimeoutError";
  }
}

/**
 * Extracts a safe, non-sensitive error code from Prisma or pg errors when available.
 */
export function getDatabaseErrorCode(error: unknown): string | undefined {
  if (error instanceof HealthCheckTimeoutError) {
    return "HEALTH_CHECK_TIMEOUT";
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }

  return undefined;
}

/**
 * Verifies PostgreSQL connectivity using a bounded `SELECT 1` query.
 * Never throws and never exposes raw database errors or credentials.
 */
export async function checkDatabaseHealth(
  timeoutMs: number = DEFAULT_HEALTH_CHECK_TIMEOUT_MS,
): Promise<DatabaseHealthResult> {
  const startedAt = performance.now();
  const boundedTimeoutMs = Math.max(1, timeoutMs);
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const queryPromise = prisma.$queryRaw`SELECT 1`;
  // Prevent unhandled rejection warnings if the timeout settles first and the query later rejects.
  void queryPromise.catch(() => {});

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new HealthCheckTimeoutError(boundedTimeoutMs));
    }, boundedTimeoutMs);
  });

  try {
    await Promise.race([queryPromise, timeoutPromise]);
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (error) {
    const errorCode = getDatabaseErrorCode(error);
    console.error(
      "[db] Database health check failed",
      errorCode ? `(code: ${errorCode})` : "",
    );

    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      errorCode,
    };
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}
