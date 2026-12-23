import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { deleteWorkspaceSavedInvestigations } from "@/lib/services/ai-data-settings-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(
      userId,
      "workspace-delete-investigations",
      3,
      60 * 60_000,
      "Too many delete attempts. Try again later.",
    );
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const result = await deleteWorkspaceSavedInvestigations(userId, workspaceId, body);
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
