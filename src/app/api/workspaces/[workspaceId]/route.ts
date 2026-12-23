import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import {
  getWorkspaceForUser,
  updateWorkspace,
} from "@/lib/services/workspace-service";
import { deleteWorkspaceWithConfirmation } from "@/lib/services/workspace-settings-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const workspace = await getWorkspaceForUser(userId, workspaceId);
    return NextResponse.json({ workspace });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const workspace = await updateWorkspace(userId, workspaceId, body);
    return NextResponse.json({ workspace });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(
      userId,
      "workspace-delete",
      3,
      60 * 60_000,
      "Too many delete attempts. Wait before trying again.",
    );
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const result = await deleteWorkspaceWithConfirmation(
      userId,
      workspaceId,
      body,
    );
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
