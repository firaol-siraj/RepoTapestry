import { after, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  createAndStartInvestigation,
  getInvestigationReportForUser,
} from "@/lib/services/investigation-pipeline-service";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export const maxDuration = 300;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "investigations-create", 20, 60_000);
    const { id } = await context.params;
    const parent = await getInvestigationReportForUser(userId, id);
    const body = (await request.json()) as Record<string, unknown>;
    const investigation = await createAndStartInvestigation(
      userId,
      {
        ...body,
        workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : parent.workspaceId,
        repo: parent.repositoryId,
      },
      { parentId: parent.id, schedule: after },
    );
    return NextResponse.json({ investigation }, { status: 201 });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
