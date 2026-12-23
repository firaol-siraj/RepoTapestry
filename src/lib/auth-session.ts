import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth";
import { DatabaseMigrationsPendingError } from "@/lib/migration-errors";
import { getPendingDatabaseMigrations } from "@/lib/services/migration-status-service";
import { ServiceError } from "@/lib/services/errors";
import { touchWorkspaceMemberActivity } from "@/lib/services/workspace-activity-service";
import { touchUserSessionActivity } from "@/lib/services/account-security-service";

export type AuthSession = Awaited<
  ReturnType<ReturnType<typeof getAuth>["api"]["getSession"]>
>;
export type AuthenticatedSession = NonNullable<AuthSession>;
export type AuthenticatedUser = AuthenticatedSession["user"];

/**
 * Returns the current verified session from Better Auth using incoming request headers,
 * or null when unauthenticated or expired.
 */
export async function getCurrentSession(): Promise<AuthSession> {
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({
    headers: requestHeaders,
  });
  if (session?.user.id) {
    try {
      await touchUserSessionActivity(session.user.id, session.session.id);
    } catch {
      // Last-active tracking is best-effort and must not block authenticated use.
    }
    try {
      await touchWorkspaceMemberActivity(session.user.id);
    } catch {
      // Activity is best-effort; it must not make an otherwise valid session fail.
    }
  }
  return session;
}

/**
 * Returns the current authenticated user, or null if not signed in.
 */
export async function getCurrentUser(): Promise<AuthenticatedUser | null> {
  const session = await getCurrentSession();
  return session?.user ?? null;
}

/**
 * Returns the authenticated user's ID on the server, or null if not signed in.
 */
export async function getAuthenticatedUserId(): Promise<string | null> {
  const session = await getCurrentSession();
  return session?.user.id ?? null;
}

/**
 * Requires a verified authenticated session on the server.
 * Redirects unauthenticated callers to `redirectTo`.
 */
export async function requireAuth(
  redirectTo = "/sign-in",
): Promise<AuthenticatedSession> {
  const session = await getCurrentSession();

  if (!session) {
    redirect(redirectTo);
  }

  if ((await getPendingDatabaseMigrations()).length > 0) {
    throw new DatabaseMigrationsPendingError();
  }

  return session;
}

/**
 * Requires an authenticated session and returns the server-verified user ID.
 */
export async function requireAuthenticatedUserId(
  redirectTo = "/sign-in",
): Promise<string> {
  const session = await requireAuth(redirectTo);
  return session.user.id;
}

/**
 * Requires an authenticated session for API route handlers, throwing a
 * ServiceError(UNAUTHORIZED, 401) instead of redirecting.
 */
export async function requireApiUserId(): Promise<string> {
  const userId = await getAuthenticatedUserId();

  if (!userId) {
    throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
  }

  return userId;
}
