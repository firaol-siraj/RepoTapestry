import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth-session";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { revokeOwnSecuritySession } from "@/lib/services/account-security-service";

export async function POST(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
): Promise<NextResponse> {
  try {
    const current = await getCurrentSession();
    if (!current) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    const { sessionId } = await context.params;
    if (!sessionId || sessionId.length > 128) throw new ServiceError("BAD_REQUEST", 400, "Invalid session identifier.");
    if (sessionId === current.session.id) throw new ServiceError("BAD_REQUEST", 400, "The current session cannot be revoked here.");
    try {
      await revokeOwnSecuritySession(current.user.id, current.session.id, sessionId, request.headers);
    } catch (error) {
      if (error instanceof Error && error.message === "Session not found.") throw new ServiceError("NOT_FOUND", 404, "Session not found.");
      throw error;
    }
    return NextResponse.json({ status: true });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
