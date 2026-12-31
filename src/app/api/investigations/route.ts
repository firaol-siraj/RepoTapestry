import { after, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  createAndStartInvestigation,
  listInvestigationsForUser,
} from "@/lib/services/investigation-pipeline-service";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export const maxDuration = 300;

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "investigations-list", 60, 60_000);
    const sp = new URL(request.url).searchParams;
    const investigations = await listInvestigationsForUser(userId, {
      repo: sp.get("repo") ?? undefined,
      workspaceId: sp.get("workspace") ?? undefined,
    });
    return NextResponse.json({ investigations });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "investigations-create", 20, 60_000);
    const body: unknown = await request.json();
    const investigation = await createAndStartInvestigation(userId, body, { schedule: after });
    return NextResponse.json({ investigation }, { status: 201 });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
