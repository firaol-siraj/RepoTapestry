import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runIndexingMaintenance } from "@/lib/services/indexing-maintenance-service";

export async function POST(request: Request): Promise<NextResponse> {
  const expected = process.env.INDEXING_MAINTENANCE_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
  if (!expected || expected.length < 32 || supplied.length !== expected.length) return new NextResponse(null, { status: 404 });
  if (!timingSafeEqual(Buffer.from(supplied, "utf8"), Buffer.from(expected, "utf8"))) return new NextResponse(null, { status: 404 });

  try {
    return NextResponse.json(await runIndexingMaintenance(), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Indexing maintenance could not run." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
