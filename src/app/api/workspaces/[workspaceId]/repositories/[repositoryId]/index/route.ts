import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { ServiceError, toHttpErrorResponse } from "@/lib/services/errors";
import { indexWorkspaceRepository } from "@/lib/services/indexing-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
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

    const indexing = await indexWorkspaceRepository(
      userId,
      workspaceId,
      repositoryId,
      body,
    );
    return NextResponse.json({ indexing });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
