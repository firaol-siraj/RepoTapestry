import { NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { getSafeNextPath } from "@/lib/auth-redirect";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const nextPath = getSafeNextPath(url.searchParams.get("next") ?? undefined);
  const session = await getAuth().api.getSession({ headers: request.headers });
  const destination = session
    ? nextPath
    : `/sign-in?next=${encodeURIComponent(nextPath)}`;
  return NextResponse.redirect(new URL(destination, url.origin));
}
