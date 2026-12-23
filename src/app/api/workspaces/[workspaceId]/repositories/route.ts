import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  createRepository,
  listRepositoriesForWorkspace,
} from "@/lib/services/repository-service";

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
    const repositories = await listRepositoriesForWorkspace(
      userId,
      workspaceId,
    );
    return NextResponse.json({ repositories });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const repository = await createRepository(userId, workspaceId, body);
    return NextResponse.json({ repository }, { status: 201 });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
