import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getRepositoryEvolutionRevisionDetail } from "@/lib/services/repository-evolution-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string; revisionId: string }>;
}

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId, revisionId } = await context.params;
    const result = await getRepositoryEvolutionRevisionDetail(
      userId,
      workspaceId,
      repositoryId,
      revisionId,
    );
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
