import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import {
  getWorkspaceGeneralSettings,
  updateWorkspaceGeneralSettings,
} from "@/lib/services/workspace-settings-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-settings-general-get", 120);
    const { workspaceId } = await context.params;
    const settings = await getWorkspaceGeneralSettings(userId, workspaceId);
    return NextResponse.json({ settings });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-settings-general-patch", 30);
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const settings = await updateWorkspaceGeneralSettings(
      userId,
      workspaceId,
      body,
    );
    return NextResponse.json({ settings });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
