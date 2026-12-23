import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { listRepositoryRevisions } from "@/lib/services/indexing-service";
import { requireReadableEvolutionRepository } from "@/lib/services/repository-evolution-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    await requireReadableEvolutionRepository(userId, workspaceId, repositoryId);
    const { searchParams } = new URL(request.url);
    const rawQuery = {
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? undefined,
    };

    const result = await listRepositoryRevisions(
      userId,
      workspaceId,
      repositoryId,
      rawQuery,
    );
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
