import "server-only";
import { prisma } from "@/lib/prisma";
import type { AuthEventType } from "@/generated/prisma/client";

const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const FAILURE_LIMIT = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export interface SafeSecuritySession {
  id: string;
  createdAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgentLabel: string;
  current: boolean;
}

export interface SecurityDb {
  session: {
    findMany(args: Record<string, unknown>): Promise<Array<{
      id: string; createdAt: Date; lastActiveAt: Date | null; expiresAt: Date;
      ipAddress: string | null; userAgent: string | null;
    }>>;
    findFirst(args: Record<string, unknown>): Promise<{ id: string } | null>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  authEvent: {
    create(args: Record<string, unknown>): Promise<{ id: string }>;
    findMany(args: Record<string, unknown>): Promise<Array<{
      id: string; type: AuthEventType; ipAddress: string | null; userAgent: string | null; createdAt: Date;
    }>>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  passwordChangeGuard: {
    findUnique(args: Record<string, unknown>): Promise<{
      userId: string; failedAttempts: number; windowStartedAt: Date; lockedUntil: Date | null;
    } | null>;
    upsert(args: Record<string, unknown>): Promise<{
      userId: string; failedAttempts: number; windowStartedAt: Date; lockedUntil: Date | null;
    }>;
    update(args: Record<string, unknown>): Promise<unknown>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
}

const defaultDb = prisma as unknown as SecurityDb;

export function userAgentLabel(userAgent: string | null | undefined): string {
  const value = userAgent?.slice(0, 1024) ?? "";
  let browser = "Unknown browser";
  if (/Edg(?:e|A|iOS)?\/(\d+)/i.test(value)) browser = `Edge ${value.match(/Edg(?:e|A|iOS)?\/(\d+)/i)?.[1]}`;
  else if (/Firefox\/(\d+)/i.test(value)) browser = `Firefox ${value.match(/Firefox\/(\d+)/i)?.[1]}`;
  else if (/Chrome\/(\d+)/i.test(value) && !/Chromium|Edg/i.test(value)) browser = `Chrome ${value.match(/Chrome\/(\d+)/i)?.[1]}`;
  else if (/Version\/(\d+).*Safari/i.test(value)) browser = `Safari ${value.match(/Version\/(\d+)/i)?.[1]}`;

  let platform = "unknown platform";
  if (/iPhone|iPad|iPod/i.test(value)) platform = "iOS";
  else if (/Android/i.test(value)) platform = "Android";
  else if (/Mac OS X|Macintosh/i.test(value)) platform = "macOS";
  else if (/Windows NT/i.test(value)) platform = "Windows";
  else if (/Linux/i.test(value)) platform = "Linux";
  return `${browser} on ${platform}`;
}

export function requestIpAddress(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const value = forwarded || headers.get("x-real-ip")?.trim();
  return value ? value.slice(0, 64) : null;
}

export async function recordAuthEvent(
  userId: string,
  type: AuthEventType,
  headers: Headers,
  db: SecurityDb = defaultDb,
  now = new Date(),
): Promise<{ id: string }> {
  return db.authEvent.create({
    data: {
      userId,
      type,
      ipAddress: requestIpAddress(headers),
      userAgent: headers.get("user-agent")?.slice(0, 1024) ?? null,
      createdAt: now,
    },
    select: { id: true },
  });
}

export async function listOwnSecuritySessions(
  userId: string,
  currentSessionId: string,
  db: SecurityDb = defaultDb,
  now = new Date(),
): Promise<SafeSecuritySession[]> {
  const sessions = await db.session.findMany({
    where: { userId, expiresAt: { gt: now } },
    select: { id: true, createdAt: true, lastActiveAt: true, expiresAt: true, ipAddress: true, userAgent: true },
    orderBy: [{ lastActiveAt: "desc" }, { createdAt: "desc" }],
  });
  return sessions.map((session) => ({
    id: session.id,
    createdAt: session.createdAt,
    lastActiveAt: session.lastActiveAt ?? session.createdAt,
    expiresAt: session.expiresAt,
    ipAddress: session.ipAddress,
    userAgentLabel: userAgentLabel(session.userAgent),
    current: session.id === currentSessionId,
  }));
}

export async function touchUserSessionActivity(
  userId: string,
  sessionId: string,
  db: SecurityDb = defaultDb,
  now = new Date(),
): Promise<void> {
  await db.session.updateMany({
    where: {
      id: sessionId,
      userId,
      OR: [{ lastActiveAt: null }, { lastActiveAt: { lte: new Date(now.getTime() - SESSION_TOUCH_INTERVAL_MS) } }],
    },
    data: { lastActiveAt: now },
  });
}

export async function revokeOwnSecuritySession(
  userId: string,
  currentSessionId: string,
  sessionId: string,
  headers: Headers,
  db: SecurityDb = defaultDb,
): Promise<void> {
  if (sessionId === currentSessionId) throw new Error("The current session cannot be revoked here.");
  const session = await db.session.findFirst({ where: { id: sessionId, userId }, select: { id: true } });
  if (!session) throw new Error("Session not found.");
  const deleted = await db.session.deleteMany({ where: { id: sessionId, userId } });
  if (deleted.count !== 1) throw new Error("Session not found.");
  await recordAuthEvent(userId, "SESSION_REVOKED", headers, db);
}

export async function revokeOtherSecuritySessions(
  userId: string,
  currentSessionId: string,
  headers: Headers,
  db: SecurityDb = defaultDb,
): Promise<number> {
  const deleted = await db.session.deleteMany({ where: { userId, id: { not: currentSessionId } } });
  if (deleted.count > 0) await recordAuthEvent(userId, "OTHER_SESSIONS_REVOKED", headers, db);
  return deleted.count;
}

export async function listOwnAuthEvents(
  userId: string,
  db: SecurityDb = defaultDb,
) {
  const events = await db.authEvent.findMany({
    where: { userId },
    select: { id: true, type: true, ipAddress: true, userAgent: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  return events.map(({ userAgent, ...event }) => ({ ...event, userAgentLabel: userAgentLabel(userAgent) }));
}

export async function assertPasswordChangeNotLocked(
  userId: string,
  db: SecurityDb = defaultDb,
  now = new Date(),
): Promise<void> {
  const guard = await db.passwordChangeGuard.findUnique({ where: { userId }, select: { lockedUntil: true } });
  if (guard?.lockedUntil && guard.lockedUntil > now) {
    const retryAfterSeconds = Math.max(1, Math.ceil((guard.lockedUntil.getTime() - now.getTime()) / 1000));
    const error = new Error("Too many incorrect password attempts. Try again later.") as Error & { retryAfterSeconds: number };
    error.retryAfterSeconds = retryAfterSeconds;
    throw error;
  }
}

export async function recordPasswordChangeFailure(
  userId: string,
  db: SecurityDb = defaultDb,
  now = new Date(),
): Promise<{ lockedUntil: Date | null }> {
  const current = await db.passwordChangeGuard.findUnique({ where: { userId }, select: { failedAttempts: true, windowStartedAt: true, lockedUntil: true } });
  if (current?.lockedUntil && current.lockedUntil > now) return { lockedUntil: current.lockedUntil };
  const inWindow = Boolean(current && now.getTime() - current.windowStartedAt.getTime() < FAILURE_WINDOW_MS);
  const updated = await db.passwordChangeGuard.upsert({
    where: { userId },
    create: { userId, failedAttempts: 1, windowStartedAt: now, lockedUntil: null },
    update: inWindow
      ? { failedAttempts: { increment: 1 } }
      : { failedAttempts: 1, windowStartedAt: now, lockedUntil: null },
  });
  const lockedUntil = updated.failedAttempts >= FAILURE_LIMIT ? new Date(now.getTime() + LOCKOUT_MS) : null;
  if (lockedUntil) await db.passwordChangeGuard.update({ where: { userId }, data: { lockedUntil } });
  return { lockedUntil };
}

export async function clearPasswordChangeFailures(userId: string, db: SecurityDb = defaultDb): Promise<void> {
  await db.passwordChangeGuard.deleteMany({ where: { userId } });
}

export async function cleanupAccountSecurityRetention(
  db: SecurityDb = defaultDb,
  now = new Date(),
): Promise<{ eventsDeleted: number; sessionIpsCleared: number }> {
  const cutoff = new Date(now.getTime() - RETENTION_MS);
  const [events, sessions] = await Promise.all([
    db.authEvent.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.session.updateMany({ where: { createdAt: { lt: cutoff }, ipAddress: { not: null } }, data: { ipAddress: null } }),
  ]);
  return { eventsDeleted: events.count, sessionIpsCleared: sessions.count };
}
