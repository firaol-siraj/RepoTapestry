import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { removeMemberForSettings, updateMemberRoleForSettings } from "@/lib/services/workspace-members-service";
import { updateMemberRoleSchema } from "@/lib/validation/workspace";

interface RouteContext {
  params: Promise<{ workspaceId: string; memberId: string }>;
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, memberId } = await context.params;
    const input = updateMemberRoleSchema.parse(await request.json());
    const member = await updateMemberRoleForSettings(userId, workspaceId, memberId, input.role);
    return NextResponse.json({ member });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, memberId } = await context.params;
    const result = await removeMemberForSettings(userId, workspaceId, memberId);
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
