import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getRepositoryIndexJob } from "@/lib/services/indexing-job-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string; jobId: string }>;
}

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId, jobId } = await context.params;
    const job = await getRepositoryIndexJob(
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
