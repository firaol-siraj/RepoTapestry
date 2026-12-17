import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getFilePreviewForUser } from "@/lib/services/code-search-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(request: Request): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "preview", 120, 60_000);

    const params = new URL(request.url).searchParams;
    const preview = await getFilePreviewForUser(userId, {
      repo: params.get("repo") ?? "",
      path: params.get("path") ?? "",
      ref: params.get("ref") ?? undefined,
      line: params.get("line") ?? "1",
      q: params.get("q") ?? undefined,
      caseSensitive: params.get("caseSensitive") === "true",
      regex: params.get("regex") === "true",
    });

    return NextResponse.json(preview);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
