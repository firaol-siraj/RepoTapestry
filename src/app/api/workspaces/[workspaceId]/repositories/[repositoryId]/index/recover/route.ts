import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { recoverStuckIndexingLock } from "@/lib/services/indexing-service";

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
    const recovery = await recoverStuckIndexingLock(
      userId,
      workspaceId,
      repositoryId,
    );
    return NextResponse.json({ recovery });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
