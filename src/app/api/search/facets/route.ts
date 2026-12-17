import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getSearchFacetsForUser } from "@/lib/services/code-search-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(request: Request): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "facets", 60, 60_000);

    const workspaceId = new URL(request.url).searchParams.get("workspace") ?? undefined;
    const facets = await getSearchFacetsForUser(userId, workspaceId);
    return NextResponse.json(facets);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
