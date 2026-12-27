import { NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getArchitectureGraphForUser } from "@/lib/services/architecture-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(
  request: Request,
  context: { params: Promise<{ repositoryId: string }> },
): Promise<NextResponse> {
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "architecture", 60, 60_000);
    const { repositoryId } = await context.params;
    const sp = new URL(request.url).searchParams;
    const layers = sp.getAll("layers");

    const data = await getArchitectureGraphForUser(userId, repositoryId, {
      ref: sp.get("ref") ?? undefined,
      depth: sp.get("depth") ?? "modules",
      ...(layers.length ? { layers } : {}),
      focus: sp.get("focus") ?? undefined,
      q: sp.get("q") ?? undefined,
      cursor: sp.get("cursor") ?? undefined,
      limit: sp.get("limit") ?? undefined,
    });

    return NextResponse.json(data);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
