import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { acceptWorkspaceInvitation } from "@/lib/services/workspace-members-service";
import { acceptInvitationSchema } from "@/lib/validation/workspace-members";

export async function POST(request: Request) {
  try {
    const actorUserId = await requireApiUserId();
    const { token } = acceptInvitationSchema.parse(await request.json());
    const accepted = await acceptWorkspaceInvitation(actorUserId, token);
    const response = NextResponse.json(accepted);
    response.cookies.set("rt-active-workspace", accepted.workspaceId, {
      httpOnly: true,
      sameSite: "lax",
      secure: new URL(request.url).protocol === "https:",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return response;
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
