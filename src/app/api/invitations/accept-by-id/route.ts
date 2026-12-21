import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { acceptWorkspaceInvitationById } from "@/lib/services/workspace-members-service";

const invitationIdSchema = z.object({ invitationId: z.string().trim().min(1).max(128) }).strict();

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { invitationId } = invitationIdSchema.parse(await request.json());
    const accepted = await acceptWorkspaceInvitationById(userId, invitationId);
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
