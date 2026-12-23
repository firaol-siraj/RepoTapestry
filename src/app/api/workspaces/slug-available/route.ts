import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { checkDirectoryWorkspaceSlug } from "@/lib/services/workspace-directory-service";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-directory-slug-check", 30, 60_000, "Too many slug checks. Wait a moment before trying again.");
    const slug = new URL(request.url).searchParams.get("slug") ?? "";
    return NextResponse.json(await checkDirectoryWorkspaceSlug(slug));
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
