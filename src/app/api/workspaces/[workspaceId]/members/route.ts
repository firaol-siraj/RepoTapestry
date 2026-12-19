import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { listWorkspaceMemberDirectory } from "@/lib/services/workspace-members-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const url = new URL(request.url);
    const result = await listWorkspaceMemberDirectory(userId, workspaceId, {
      q: url.searchParams.get("q") ?? undefined,
      role: url.searchParams.get("role") ?? undefined,
      cursor: url.searchParams.get("cursor") ?? undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

