import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getArchitectureEdgeDetailForUser } from "@/lib/services/architecture-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  request: Request,
  context: { params: Promise<{ repositoryId: string; edgeId: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "architecture-detail", 90, 60_000);
    const { repositoryId, edgeId } = await context.params;
    const ref = new URL(request.url).searchParams.get("ref") ?? undefined;
    const data = await getArchitectureEdgeDetailForUser(
      userId,
      repositoryId,
      decodeURIComponent(edgeId),
      ref,
    );
    return NextResponse.json(data);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
