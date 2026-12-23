import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { searchRepositoryEvolution } from "@/lib/services/repository-evolution-history-service";
import { evolutionSearchQuerySchema } from "@/lib/validation/repository-evolution";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    const input = evolutionSearchQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams.entries()));
    const results = await searchRepositoryEvolution(userId, workspaceId, repositoryId, input.q, input.branch, input.limit);
    return NextResponse.json(results);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
