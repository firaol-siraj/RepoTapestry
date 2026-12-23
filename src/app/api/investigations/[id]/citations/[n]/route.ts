import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { getInvestigationReportForUser } from "@/lib/services/investigation-pipeline-service";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; n: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { id, n } = await context.params;
    const index = Number.parseInt(n, 10);
    const report = await getInvestigationReportForUser(userId, id);
    const citation = report.citations.find((c) => c.index === index);
    if (!citation) {
      throw new ServiceError("NOT_FOUND", 404, "Citation not found.");
    }
    return NextResponse.json({ citation });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
