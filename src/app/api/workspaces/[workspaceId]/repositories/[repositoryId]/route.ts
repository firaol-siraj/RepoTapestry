import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { handleRepositoryDetailGet } from "@/lib/routes/repository-detail-handler";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  deleteRepository,
  getRepositoryForWorkspace,
  updateRepository,
} from "@/lib/services/repository-service";

interface RouteContext {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  return handleRepositoryDetailGet(context, {
    authenticate: requireApiUserId,
    getRepository: getRepositoryForWorkspace,
  });
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    const body: unknown = await request.json();
    const repository = await updateRepository(
      userId,
      workspaceId,
      repositoryId,
      body,
    );
    return NextResponse.json({ repository });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId, repositoryId } = await context.params;
    const result = await deleteRepository(userId, workspaceId, repositoryId);
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
