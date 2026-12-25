import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { cancelRepositoryIndexJob } from "@/lib/services/indexing-job-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string; jobId: string }>;
}

export async function POST(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId, jobId } = await context.params;
    const job = await cancelRepositoryIndexJob(
      userId,
      workspaceId,
      repositoryId,
      jobId,
    );
    return NextResponse.json(
      { job },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
