import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { listRepositoryEvolution } from "@/lib/services/repository-evolution-history-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    const search = new URL(request.url).searchParams;
    const query = Object.fromEntries(search.entries());
    const data = await listRepositoryEvolution(userId, workspaceId, repositoryId, query);
    return NextResponse.json(data);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
