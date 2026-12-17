import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { searchCodeForUser } from "@/lib/services/code-search-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(request: Request): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "search", 60, 60_000);

    const url = new URL(request.url);
    const params = url.searchParams;
    const result = await searchCodeForUser(userId, {
      q: params.get("q") ?? "",
      scope: params.get("scope") ?? "all",
      workspaceId: params.get("workspace") ?? undefined,
      repo: params.getAll("repo"),
      lang: params.getAll("lang"),
      path: params.get("path") ?? "",
      branch: params.get("branch") ?? "",
      caseSensitive: params.get("caseSensitive") === "true" || params.get("case") === "1",
      regex: params.get("regex") === "true" || params.get("regex") === "1",
      cursor: params.get("cursor") ?? undefined,
      limit: params.get("limit") ?? undefined,
    });

    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
