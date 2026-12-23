import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { getCurrentSession } from "@/lib/auth-session";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { recordAuthEvent } from "@/lib/services/account-security-service";
import { validatePassword } from "@/lib/auth/password-policy";
import { createInvitationEmailSender } from "@/lib/services/invitation-email-service";
import {
  assertPasswordChangeNotLocked,
  clearPasswordChangeFailures,
  recordPasswordChangeFailure,
} from "@/lib/services/account-security-service";

const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password.").max(128),
  newPassword: z.string().min(8, "Use at least 8 characters.").max(128, "Use 128 characters or fewer.").refine((value) => validatePassword(value) === null, { message: "Use at least 8 characters, one uppercase letter and one number, and avoid common passwords." }),
}).strict();

function authErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  if ("code" in payload && typeof payload.code === "string") return payload.code;
  if ("error" in payload && payload.error && typeof payload.error === "object" && "code" in payload.error && typeof payload.error.code === "string") return payload.error.code;
  return null;
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const session = await getCurrentSession();
    if (!session) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    let body: unknown;
    try { body = await request.json(); } catch { throw new ServiceError("BAD_REQUEST", 400, "Send a valid password change."); }
    const values = passwordChangeSchema.parse(body);
    await assertPasswordChangeNotLocked(session.user.id);

    const result = await getAuth().api.changePassword({
      headers: request.headers,
      body: { ...values, revokeOtherSessions: true },
      asResponse: true,
    });
    const payload: unknown = await result.clone().json().catch(() => null);
    if (!result.ok) {
      if (authErrorCode(payload) === "INVALID_PASSWORD") {
        const failure = await recordPasswordChangeFailure(session.user.id);
        if (failure.lockedUntil) {
          const response = NextResponse.json({ error: { code: "RATE_LIMITED", message: "Too many incorrect password attempts. Try again in 15 minutes." } }, { status: 429 });
          response.headers.set("Retry-After", "900");
          return response;
        }
        throw new ServiceError("BAD_REQUEST", 400, "Your current password is incorrect.");
      }
      if (authErrorCode(payload) === "CREDENTIAL_ACCOUNT_NOT_FOUND") {
        throw new ServiceError("PRECONDITION_FAILED", 412, "This account does not have a password sign-in method.");
      }
      throw new ServiceError("BAD_REQUEST", 400, "Password could not be changed. Check the current password and try again.");
    }
    await clearPasswordChangeFailures(session.user.id);
    try {
      const event = await recordAuthEvent(session.user.id, "PASSWORD_CHANGED", request.headers);
      const sender = createInvitationEmailSender();
      if (sender.configured || process.env.NODE_ENV === "development") {
        try {
          await sender.send({ kind: "password-changed", to: session.user.email, idempotencyKey: `security-password-${event.id}` });
        } catch {
          // A delivery failure cannot undo a completed password update.
        }
      }
    } catch {
      // Don't turn a completed password update into a failure if event storage is unavailable.
    }

    // Better Auth rotates the current session and returns its token in the
    // native response. Forward only cookies so the browser keeps its session.
    const safeResponse = NextResponse.json({ status: true });
    const responseHeaders = result.headers as Headers & { getSetCookie?: () => string[] };
    for (const cookie of responseHeaders.getSetCookie?.() ?? []) safeResponse.headers.append("set-cookie", cookie);
    return safeResponse;
  } catch (error) {
    const retryAfterSeconds = error && typeof error === "object" && "retryAfterSeconds" in error && typeof error.retryAfterSeconds === "number"
      ? error.retryAfterSeconds
      : null;
    if (retryAfterSeconds) {
      const response = toHttpErrorResponse(new ServiceError("RATE_LIMITED", 429, "Too many incorrect password attempts. Try again later."));
      response.headers.set("Retry-After", String(retryAfterSeconds));
      return response;
    }
    return toHttpErrorResponse(error);
  }
}
