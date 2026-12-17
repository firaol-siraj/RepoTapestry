import { connection, NextResponse } from "next/server";
import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import { getGitHubConnectionStatus } from "@/lib/services/github-integration-service";

export async function GET(): Promise<NextResponse> {
  await connection();
  try {
    const userId = await requireApiUserId();
    const github = await getGitHubConnectionStatus(userId);
    return NextResponse.json({ github });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
