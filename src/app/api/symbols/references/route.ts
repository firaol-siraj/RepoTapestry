import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { getSymbolReferencesForUser } from "@/lib/services/code-search-service";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { enforceUserRateLimit } from "@/lib/services/rate-limit";

export async function GET(request: Request): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    enforceUserRateLimit(userId, "references", 60, 60_000);

    const params = new URL(request.url).searchParams;
    const references = await getSymbolReferencesForUser(userId, {
      repo: params.get("repo") ?? "",
      symbol: params.get("symbol") ?? "",
      filePath: params.get("filePath") ?? undefined,
      ref: params.get("ref") ?? undefined,
    });

    return NextResponse.json({ references });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
