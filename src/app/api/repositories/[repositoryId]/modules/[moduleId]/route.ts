import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getArchitectureModuleDetailForUser } from "@/lib/services/architecture-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  request: Request,
  context: { params: Promise<{ repositoryId: string; moduleId: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "architecture-detail", 90, 60_000);
    const { repositoryId, moduleId } = await context.params;
    const ref = new URL(request.url).searchParams.get("ref") ?? undefined;
    const data = await getArchitectureModuleDetailForUser(
      userId,
      repositoryId,
      decodeURIComponent(moduleId),
      ref,
    );
    return NextResponse.json(data);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
