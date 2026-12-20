import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth-session";
import { toHttpErrorResponse, ServiceError } from "@/lib/services/errors";
import { listOwnSecuritySessions } from "@/lib/services/account-security-service";

export async function GET(): Promise<NextResponse> {
  try {
    const session = await getCurrentSession();
    if (!session) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    const sessions = await listOwnSecuritySessions(session.user.id, session.session.id);
    return NextResponse.json({ sessions });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
