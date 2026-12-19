import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { acceptWorkspaceInvitation } from "@/lib/services/workspace-members-service";
import { acceptInvitationSchema } from "@/lib/validation/workspace-members";

export async function POST(request: Request) {
  try {
    const actorUserId = await requireApiUserId();
    const { token } = acceptInvitationSchema.parse(await request.json());
    return NextResponse.json(await acceptWorkspaceInvitation(actorUserId, token));
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
