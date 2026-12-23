import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getRepositoryEvolutionDiff } from "@/lib/services/repository-evolution-history-service";
import { evolutionCommitParamsSchema, evolutionDiffQuerySchema } from "@/lib/validation/repository-evolution";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string; sha: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const routeParams = await context.params;
    const params = evolutionCommitParamsSchema.parse({ sha: routeParams.sha });
    const { workspaceId, repositoryId } = routeParams;
    const input = evolutionDiffQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams.entries()));
    const diff = await getRepositoryEvolutionDiff(userId, workspaceId, repositoryId, params.sha, input.path);
    return NextResponse.json(diff);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
