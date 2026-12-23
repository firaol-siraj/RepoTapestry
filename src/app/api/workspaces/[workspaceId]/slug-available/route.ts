import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { checkWorkspaceSlugAvailability } from "@/lib/services/workspace-settings-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(
      userId,
      "workspace-settings-slug-check",
      20,
      60_000,
      "Too many slug checks. Wait a moment before trying again.",
    );
    const { workspaceId } = await context.params;
    const slug = new URL(request.url).searchParams.get("slug") ?? "";
    const result = await checkWorkspaceSlugAvailability(
      userId,
      workspaceId,
      slug,
    );
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
