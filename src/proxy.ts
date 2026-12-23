import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

const PROTECTED_PREFIXES = [
  "/dashboard",
  "/workspaces",
  "/repositories",
  "/investigations",
  "/settings",
];

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // Optimistic cookie check for protected routes only.
  // Authoritative session validation (and authenticated redirects from /sign-in or /sign-up)
  // is performed server-side via getCurrentSession() to avoid redirect loops on expired cookies.
  const sessionCookie = getSessionCookie(request);

  const developmentFixturePreview =
    process.env.NODE_ENV !== "production" &&
    matchesPrefix(pathname, ["/dashboard/settings/preview", "/workspaces/preview"]);

  if (
    matchesPrefix(pathname, PROTECTED_PREFIXES) &&
    !sessionCookie &&
    !developmentFixturePreview
  ) {
    const signInUrl = new URL("/sign-in", request.url);
    signInUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(signInUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/workspaces/:path*",
    "/repositories/:path*",
    "/investigations/:path*",
    "/settings/:path*",
  ],
};
