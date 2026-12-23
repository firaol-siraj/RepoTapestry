import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getWorkspaceIndexingSettings, updateWorkspaceIndexingSettings } from "@/lib/services/indexing-settings-service";

interface RouteContext { params: Promise<{ workspaceId: string }> }

export async function GET(_request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-indexing-settings-get", 120);
    const { workspaceId } = await context.params;
    const settings = await getWorkspaceIndexingSettings(userId, workspaceId);
    return NextResponse.json({ settings }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-indexing-settings-patch", 30);
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const result = await updateWorkspaceIndexingSettings(userId, workspaceId, body);
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
