import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getInvestigationReportForUser } from "@/lib/services/investigation-pipeline-service";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "investigations-get", 90, 60_000);
    const { id } = await context.params;
    const investigation = await getInvestigationReportForUser(userId, id);
    return NextResponse.json({ investigation });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
