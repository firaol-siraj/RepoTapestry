import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { openWorkspaceForUser } from "@/lib/services/workspace-directory-service";

const openWorkspaceSchema = z.object({ workspaceId: z.string().trim().min(1).max(128) }).strict();

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = openWorkspaceSchema.parse(await request.json());
    const redirectTo = await openWorkspaceForUser(userId, workspaceId);
    const response = NextResponse.json({ redirectTo });
    response.cookies.set("rt-active-workspace", workspaceId, {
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
