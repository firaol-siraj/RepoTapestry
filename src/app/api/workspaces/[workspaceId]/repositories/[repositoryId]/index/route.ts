import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { enqueueManualIndexJob } from "@/lib/services/indexing-job-service";
import { triggerLocalIndexWorker } from "@/lib/services/indexing-maintenance-service";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "repository-index", 10);
    const { workspaceId, repositoryId } = await context.params;

    const rawText = await request.text();
    let body: unknown = {};
    if (rawText.trim() !== "") {
      try {
        body = JSON.parse(rawText);
      } catch {
        throw new ServiceError(
          "BAD_REQUEST",
          400,
          "Invalid JSON request body.",
        );
      }
    }

    const result = await enqueueManualIndexJob(
      userId,
      workspaceId,
      repositoryId,
      body,
    );
    triggerLocalIndexWorker();
    return NextResponse.json(result, {
      status: 202,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
