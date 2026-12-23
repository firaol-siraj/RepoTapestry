import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { queueWorkspaceReindex } from "@/lib/services/indexing-settings-service";

interface RouteContext { params: Promise<{ workspaceId: string }> }

export async function POST(_request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-reindex", 3);
    const { workspaceId } = await context.params;
    const result = await queueWorkspaceReindex(userId, workspaceId);
    return NextResponse.json(result, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
