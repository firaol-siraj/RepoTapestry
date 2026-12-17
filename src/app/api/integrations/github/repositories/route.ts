import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { discoverGitHubRepositories } from "@/lib/services/github-repository-service";

export async function GET(request: Request): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    const { searchParams } = new URL(request.url);
    const rawQuery = {
      page: searchParams.get("page") ?? undefined,
      perPage: searchParams.get("perPage") ?? undefined,
    };

    const result = await discoverGitHubRepositories(userId, rawQuery);
    return NextResponse.json(result);
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
