import { getAuth } from "@/lib/auth";
import { createConfirmedLogoutHandler } from "@/lib/auth/logout-handler";
import { prisma } from "@/lib/prisma";

export const POST = createConfirmedLogoutHandler({
  async getCurrentSessionToken(request) {
    const current = await getAuth().api.getSession({
      headers: request.headers,
      query: { disableCookieCache: true },
    });
    return current?.session.token ?? null;
  },
  async callBetterAuthSignOut(request) {
    const signOutUrl = new URL(request.url);
    signOutUrl.pathname = "/api/auth/sign-out";
    signOutUrl.search = "";
    return getAuth().handler(new Request(signOutUrl, {
      method: "POST",
      headers: request.headers,
    }));
  },
  async hasSessionToken(token) {
    return Boolean(await prisma.session.findUnique({
      where: { token },
      select: { id: true },
    }));
  },
});
