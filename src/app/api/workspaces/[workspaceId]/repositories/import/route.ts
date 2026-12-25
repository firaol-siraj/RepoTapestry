import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { importGitHubRepositoryAndEnqueue } from "@/lib/services/github-repository-service";
import { triggerLocalIndexWorker } from "@/lib/services/indexing-maintenance-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const result = await importGitHubRepositoryAndEnqueue(
      userId,
      workspaceId,
      body,
    );
    triggerLocalIndexWorker();
    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
