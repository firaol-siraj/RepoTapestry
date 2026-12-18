import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  getWorkspaceAIDataSettings,
  updateWorkspaceAIInvestigations,
} from "@/lib/services/ai-data-settings-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(_request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-ai-data-get", 120);
    const { workspaceId } = await context.params;
    const settings = await getWorkspaceAIDataSettings(userId, workspaceId);
    return NextResponse.json({ settings }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-ai-data-patch", 30);
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const result = await updateWorkspaceAIInvestigations(userId, workspaceId, body);
    return NextResponse.json({ settings: result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
