import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { transferOwnershipForSettings } from "@/lib/services/workspace-members-service";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    const { workspaceId } = await context.params;
    const body: unknown = await request.json();
    const result = await transferOwnershipForSettings(userId, workspaceId, body);
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
