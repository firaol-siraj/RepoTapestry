import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { listOwnAuthEvents } from "@/lib/services/account-security-service";

export async function GET(): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    return NextResponse.json({ events: await listOwnAuthEvents(userId) });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
