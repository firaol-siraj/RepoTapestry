import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  createWorkspaceFromDirectory,
  getWorkspaceDirectoryForUser,
  WorkspaceSlugTakenError,
} from "@/lib/services/workspace-directory-service";

export async function GET(): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    return NextResponse.json(await getWorkspaceDirectoryForUser(userId));
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const body: unknown = await request.json();
    const result = await createWorkspaceFromDirectory(userId, body);
    const response = NextResponse.json(result, { status: 201 });
    response.cookies.set("rt-active-workspace", result.workspace.id, {
      httpOnly: true,
      sameSite: "lax",
      secure: new URL(request.url).protocol === "https:",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return response;
  } catch (error) {
    if (error instanceof WorkspaceSlugTakenError) {
      return NextResponse.json({ error: { code: error.code, message: error.message, field: error.field, suggestion: error.suggestion } }, { status: error.statusCode });
    }
    return toHttpErrorResponse(error);
  }
}
