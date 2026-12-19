import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { revokeWorkspaceInvitation } from "@/lib/services/workspace-members-service";

interface RouteContext { params: Promise<{ workspaceId: string; invitationId: string }> }

export async function POST(_request: Request, context: RouteContext) {
  try {
    const actorUserId = await requireApiUserId();
    const { workspaceId, invitationId } = await context.params;
    return NextResponse.json(await revokeWorkspaceInvitation(actorUserId, workspaceId, invitationId));
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
