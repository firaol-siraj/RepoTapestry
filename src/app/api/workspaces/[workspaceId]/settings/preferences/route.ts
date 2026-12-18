import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { updateWorkspacePreferences } from "@/lib/services/workspace-settings-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-settings-preferences-patch", 30);
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const settings = await updateWorkspacePreferences(userId, workspaceId, body);
    return NextResponse.json({ settings });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
