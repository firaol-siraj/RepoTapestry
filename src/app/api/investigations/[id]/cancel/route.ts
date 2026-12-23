import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { cancelInvestigationForUser } from "@/lib/services/investigation-pipeline-service";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { id } = await context.params;
    await cancelInvestigationForUser(userId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
