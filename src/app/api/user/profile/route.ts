import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { updateOwnProfileName } from "@/lib/services/user-profile-service";

export async function PATCH(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: { code: "BAD_REQUEST", message: "Send a valid JSON profile update." } }, { status: 400 });
    }
    const profile = await updateOwnProfileName(userId, body);
    return NextResponse.json({ profile });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
