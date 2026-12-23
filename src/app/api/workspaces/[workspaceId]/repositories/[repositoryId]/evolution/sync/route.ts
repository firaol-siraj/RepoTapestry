import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { syncRepositoryEvolution } from "@/lib/services/repository-evolution-history-service";
import { evolutionSyncBodySchema } from "@/lib/validation/repository-evolution";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    const body: unknown = await request.json();
    const input = evolutionSyncBodySchema.parse(body);
    const result = await syncRepositoryEvolution(userId, workspaceId, repositoryId, input.branch);
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
