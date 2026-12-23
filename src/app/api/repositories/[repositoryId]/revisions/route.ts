import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { listArchitectureRevisionsForUser } from "@/lib/services/architecture-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  _request: Request,
  context: { params: Promise<{ repositoryId: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "architecture-revisions", 60, 60_000);
    const { repositoryId } = await context.params;
    const revisions = await listArchitectureRevisionsForUser(userId, repositoryId);
    return NextResponse.json({ revisions });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
