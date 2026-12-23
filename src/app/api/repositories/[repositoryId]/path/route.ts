import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getArchitecturePathForUser } from "@/lib/services/architecture-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  request: Request,
  context: { params: Promise<{ repositoryId: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "architecture-path", 60, 60_000);
    const { repositoryId } = await context.params;
    const sp = new URL(request.url).searchParams;
    const path = await getArchitecturePathForUser(userId, repositoryId, {
      from: sp.get("from") ?? "",
      to: sp.get("to") ?? "",
      ref: sp.get("ref") ?? undefined,
    });
    return NextResponse.json({ path });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
