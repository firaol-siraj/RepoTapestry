import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processWorkspaceSnapshotCleanupTasks } from "@/lib/services/workspace-settings-service";
import { cleanupAccountSecurityRetention } from "@/lib/services/account-security-service";

export async function POST(request: Request): Promise<NextResponse> {
  const expected = process.env.WORKSPACE_SNAPSHOT_CLEANUP_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";

  if (!expected || supplied.length !== expected.length) {
    return new NextResponse(null, { status: 404 });
  }
  if (
    !timingSafeEqual(Buffer.from(supplied, "utf8"), Buffer.from(expected, "utf8"))
  ) {
    return new NextResponse(null, { status: 404 });
  }

  try {
    const result = await processWorkspaceSnapshotCleanupTasks({ limit: 100 });
    const accountSecurity = await cleanupAccountSecurityRetention();
    return NextResponse.json({ ...result, accountSecurity });
  } catch {
    return NextResponse.json(
      { error: "Workspace snapshot cleanup could not run." },
      { status: 503 },
    );
  }
}
