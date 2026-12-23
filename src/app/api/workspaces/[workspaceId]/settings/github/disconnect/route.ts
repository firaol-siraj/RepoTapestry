import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { scheduleWorkspaceGitHubDisconnect } from "@/lib/services/github-disconnect-service";

interface RouteContext { params: Promise<{ workspaceId: string }> }
const bodySchema = z.object({ slug: z.string().min(1).max(40) }).strict();

export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-github-disconnect", 3, 60_000, "Too many disconnect requests. Wait a moment and try again.");
    const { workspaceId } = await context.params;
    const input = bodySchema.parse(await request.json());
    const result = await scheduleWorkspaceGitHubDisconnect(userId, workspaceId, input.slug);
    return NextResponse.json(result, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
