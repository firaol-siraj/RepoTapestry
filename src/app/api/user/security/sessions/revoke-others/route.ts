import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth-session";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { revokeOtherSecuritySessions } from "@/lib/services/account-security-service";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const current = await getCurrentSession();
    if (!current) throw new ServiceError("UNAUTHORIZED", 401, "Authentication required.");
    const revokedCount = await revokeOtherSecuritySessions(current.user.id, current.session.id, request.headers);
    return NextResponse.json({ status: true, revokedCount });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
