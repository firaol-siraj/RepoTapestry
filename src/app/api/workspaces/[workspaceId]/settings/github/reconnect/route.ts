import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";
import { cancelWorkspaceGitHubDisconnect } from "@/lib/services/github-disconnect-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import { prisma } from "@/lib/prisma";

interface RouteContext { params: Promise<{ workspaceId: string }> }
const bodySchema = z.object({ phase: z.enum(["start", "complete"]) }).strict();

export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "workspace-github-reconnect", 10);
    const { workspaceId } = await context.params;
    const input = bodySchema.parse(await request.json());
    if (input.phase === "start") {
      await requireSettingsWorkspaceMembership(userId, workspaceId, prisma, "RECONNECT_OWN_GITHUB");
      const configured = Boolean(process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim());
      if (!configured) return NextResponse.json({ error: { message: "GitHub OAuth is not configured on this server." } }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
      return NextResponse.json({ callbackURL: `/dashboard/settings/github?workspace=${encodeURIComponent(workspaceId)}&github=connected`, errorCallbackURL: `/dashboard/settings/github?workspace=${encodeURIComponent(workspaceId)}&github=error` }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const result = await cancelWorkspaceGitHubDisconnect(userId, workspaceId);
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
