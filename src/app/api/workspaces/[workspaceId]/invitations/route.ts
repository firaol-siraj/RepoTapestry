import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { createWorkspaceInvitation, listWorkspaceInvitations } from "@/lib/services/workspace-members-service";
import { invitationStatusSchema, memberDirectoryQuerySchema } from "@/lib/validation/workspace-members";

interface RouteContext { params: Promise<{ workspaceId: string }> }

export async function GET(request: Request, context: RouteContext) {
  try {
    const actorUserId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const params = new URL(request.url).searchParams;
    const status = invitationStatusSchema.parse(params.get("status") ?? "ALL");
    const query = memberDirectoryQuerySchema.pick({ cursor: true }).parse({ cursor: params.get("cursor") ?? undefined });
    return NextResponse.json(await listWorkspaceInvitations(actorUserId, workspaceId, status, query));
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const actorUserId = await requireApiUserId();
    const { workspaceId } = await context.params;
    return NextResponse.json(await createWorkspaceInvitation(actorUserId, workspaceId, await request.json()), { status: 201 });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
