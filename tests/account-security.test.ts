import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthEventType } from "../src/generated/prisma/client";
import type { SecurityDb } from "../src/lib/services/account-security-service";
import {
  assertPasswordChangeNotLocked,
  cleanupAccountSecurityRetention,
  listOwnAuthEvents,
  listOwnSecuritySessions,
  recordPasswordChangeFailure,
  revokeOwnSecuritySession,
  revokeOtherSecuritySessions,
  touchUserSessionActivity,
  userAgentLabel,
} from "../src/lib/services/account-security-service";

function fakeDb(overrides: {
  session?: Partial<SecurityDb["session"]>;
  authEvent?: Partial<SecurityDb["authEvent"]>;
  passwordChangeGuard?: Partial<SecurityDb["passwordChangeGuard"]>;
} = {}): SecurityDb {
  return {
    session: {
      findMany: async () => [],
      findFirst: async () => null,
      deleteMany: async () => ({ count: 0 }),
      updateMany: async () => ({ count: 0 }),
      ...overrides.session,
    },
    authEvent: {
      create: async () => ({ id: "event-a" }),
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
      ...overrides.authEvent,
    },
    passwordChangeGuard: {
      findUnique: async () => null,
      upsert: async () => ({ userId: "user-a", failedAttempts: 1, windowStartedAt: new Date(), lockedUntil: null }),
      update: async () => undefined,
      deleteMany: async () => ({ count: 0 }),
      ...overrides.passwordChangeGuard,
    },
  };
}

describe("account security sessions", () => {
  it("queries only the authenticated user's sessions and omits token fields", async () => {
    let query: Record<string, unknown> | undefined;
    const sessions = await listOwnSecuritySessions("user-a", "session-a", fakeDb({
      session: {
        findMany: async (args) => {
          query = args;
          return [{ id: "session-a", createdAt: new Date("2026-01-01T00:00:00Z"), lastActiveAt: null, expiresAt: new Date("2026-01-09T00:00:00Z"), ipAddress: "192.0.2.8", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" }];
        },
      },
    }));
    const where = query?.where as { userId: string; expiresAt: { gt: unknown } };
    assert.equal(where.userId, "user-a");
    assert.ok(where.expiresAt.gt instanceof Date);
    assert.equal(sessions[0]?.current, true);
    assert.equal(sessions[0]?.userAgentLabel, "Chrome 131 on macOS");
    assert.equal("token" in (sessions[0] ?? {}), false);
    assert.equal(sessions[0]?.lastActiveAt.toISOString(), "2026-01-01T00:00:00.000Z");
  });

  it("refuses to revoke the current session", async () => {
    let deleteCalls = 0;
    const db = fakeDb({ session: { deleteMany: async () => { deleteCalls += 1; return { count: 1 }; } } });
    await assert.rejects(() => revokeOwnSecuritySession("user-a", "session-a", "session-a", new Headers(), db), /current session cannot be revoked/);
    assert.equal(deleteCalls, 0);
  });

  it("does not allow a session from another user to be revoked", async () => {
    let deleteCalls = 0;
    let findWhere: unknown;
    const db = fakeDb({ session: {
      findFirst: async ({ where }) => { findWhere = where; return null; },
      deleteMany: async () => { deleteCalls += 1; return { count: 1 }; },
    } });
    await assert.rejects(() => revokeOwnSecuritySession("user-b", "session-b-current", "session-a", new Headers(), db), /Session not found/);
    assert.deepEqual(findWhere, { id: "session-a", userId: "user-b" });
    assert.equal(deleteCalls, 0);
  });

  it("scopes revoke-all to the owner and excludes the current session", async () => {
    let where: unknown;
    let eventType: AuthEventType | undefined;
    const db = fakeDb({
      session: { deleteMany: async (args) => { where = args.where; return { count: 2 }; } },
      authEvent: { create: async ({ data }) => { eventType = (data as { type: AuthEventType }).type; return { id: "event-b" }; } },
    });
    assert.equal(await revokeOtherSecuritySessions("user-b", "current-b", new Headers({ "user-agent": "Firefox/132 (X11; Linux x86_64)" }), db), 2);
    assert.deepEqual(where, { userId: "user-b", id: { not: "current-b" } });
    assert.equal(eventType, "OTHER_SESSIONS_REVOKED");
  });

  it("limits activity queries to the owner's latest ten events", async () => {
    let query: Record<string, unknown> | undefined;
    await listOwnAuthEvents("user-b", fakeDb({ authEvent: { findMany: async (args) => { query = args; return []; } } }));
    assert.deepEqual(query?.where, { userId: "user-b" });
    assert.equal(query?.take, 10);
    assert.deepEqual(query?.orderBy, { createdAt: "desc" });
  });

  it("updates activity only for the owned session and after the five-minute threshold", async () => {
    let args: Record<string, unknown> | undefined;
    await touchUserSessionActivity("user-a", "session-a", fakeDb({ session: { updateMany: async (input) => { args = input; return { count: 1 }; } } }), new Date("2026-12-20T10:00:00Z"));
    assert.deepEqual(args?.where && (args.where as Record<string, unknown>).id, "session-a");
    assert.deepEqual(args?.where && (args.where as Record<string, unknown>).userId, "user-a");
    assert.deepEqual(args?.where && (args.where as Record<string, unknown>).OR, [
      { lastActiveAt: null },
      { lastActiveAt: { lte: new Date("2026-12-20T09:55:00Z") } },
    ]);
  });
});

describe("password lockout and user-agent labels", () => {
  it("labels the browser and platform without inventing a device model", () => {
    assert.equal(userAgentLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"), "Chrome 131 on macOS");
    assert.equal(userAgentLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15 Safari/604.1"), "Safari 18 on iOS");
    assert.equal(userAgentLabel(""), "Unknown browser on unknown platform");
    assert.equal(userAgentLabel("Mozilla/5.0 (X11; Linux x86_64) Firefox/132.0"), "Firefox 132 on Linux");
  });

  it("locks password changes after five failures in the 15-minute window", async () => {
    const state = { failedAttempts: 0, windowStartedAt: new Date("2026-12-20T10:00:00Z"), lockedUntil: null as Date | null };
    const updates: Array<Record<string, unknown>> = [];
    const db = fakeDb({ passwordChangeGuard: {
      findUnique: async () => ({ userId: "user-a", ...state }),
      upsert: async ({ update }) => {
        const data = update as { failedAttempts: number | { increment: number }; windowStartedAt?: Date; lockedUntil?: Date | null };
        state.failedAttempts = typeof data.failedAttempts === "number" ? data.failedAttempts : state.failedAttempts + data.failedAttempts.increment;
        if (data.windowStartedAt) state.windowStartedAt = data.windowStartedAt;
        state.lockedUntil = data.lockedUntil ?? null;
        return { userId: "user-a", ...state };
      },
      update: async ({ data }) => {
        updates.push(data as Record<string, unknown>);
        state.lockedUntil = (data as { lockedUntil?: Date }).lockedUntil ?? null;
        return undefined;
      },
    } });
    const now = new Date("2026-12-20T10:01:00Z");
    for (let index = 0; index < 4; index += 1) await recordPasswordChangeFailure("user-a", db, now);
    assert.equal((await recordPasswordChangeFailure("user-a", db, now)).lockedUntil?.toISOString(), "2026-12-20T10:16:00.000Z");
    assert.equal(updates.length, 1);
    await assert.rejects(() => assertPasswordChangeNotLocked("user-a", db, now), /Too many incorrect password attempts/);
  });

  it("deletes old activity and clears session IPs at the 90-day cutoff", async () => {
    const calls: Record<string, unknown>[] = [];
    const result = await cleanupAccountSecurityRetention(fakeDb({
      authEvent: { deleteMany: async (args) => { calls.push(args); return { count: 3 }; } },
      session: { updateMany: async (args) => { calls.push(args); return { count: 2 }; } },
    }), new Date("2026-12-20T00:00:00Z"));
    assert.deepEqual(result, { eventsDeleted: 3, sessionIpsCleared: 2 });
    assert.equal((((calls[0]?.where as { createdAt: { lt: Date } }).createdAt.lt).toISOString()), "2026-09-21T00:00:00.000Z");
    assert.deepEqual(calls[1]?.data, { ipAddress: null });
  });
});
