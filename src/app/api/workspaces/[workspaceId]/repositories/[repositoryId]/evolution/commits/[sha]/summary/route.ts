import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { generateRepositoryEvolutionCommitSummary } from "@/lib/services/repository-evolution-history-service";
import { evolutionCommitParamsSchema } from "@/lib/validation/repository-evolution";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string; sha: string }>;
}

export async function POST(_request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const params = await context.params;
    const { sha } = evolutionCommitParamsSchema.parse(params);
    const summary = await generateRepositoryEvolutionCommitSummary(userId, params.workspaceId, params.repositoryId, sha);
    return NextResponse.json(summary, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
