import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { syncWorkspaceGitHubRepository } from "@/lib/services/github-repository-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function POST(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    const repository = await syncWorkspaceGitHubRepository(
      userId,
      workspaceId,
      repositoryId,
    );
    return NextResponse.json({ repository });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
