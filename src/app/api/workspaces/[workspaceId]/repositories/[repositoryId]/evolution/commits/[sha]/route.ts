import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getRepositoryEvolutionCommit } from "@/lib/services/repository-evolution-history-service";
import { evolutionCommitParamsSchema } from "@/lib/validation/repository-evolution";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string; sha: string }>;
}

export async function GET(_request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const routeParams = await context.params;
    const params = evolutionCommitParamsSchema.parse({ sha: routeParams.sha });
    const { workspaceId, repositoryId } = routeParams;
    const commit = await getRepositoryEvolutionCommit(userId, workspaceId, repositoryId, params.sha);
    return NextResponse.json(commit);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
