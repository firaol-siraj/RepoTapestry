import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const repositories = await listRepositoriesForWorkspace(
      userId,
      workspaceId,
    );
    return NextResponse.json({ repositories });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
