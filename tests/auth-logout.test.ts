import test from "node:test";
import assert from "node:assert/strict";
import { createConfirmedLogoutHandler } from "../src/lib/auth/logout-handler";

test("logout forwards Better Auth success only after server-side session deletion", async () => {
  let active = true;
  const handler = createConfirmedLogoutHandler({
    getCurrentSessionToken: async () => "session-token-secret",
    callBetterAuthSignOut: async () => {
      active = false;
      return new Response(JSON.stringify({ success: true }), {
        headers: { "set-cookie": "better-auth.session_token=; Max-Age=0; HttpOnly; SameSite=Lax" },
      });
    },
    hasSessionToken: async () => active,
  });

  const response = await handler(new Request("https://example.test/api/auth/logout", { method: "POST" }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.equal(active, false);
});

test("logout with failed database deletion returns unavailable without clearing the session cookie", async () => {
  const handler = createConfirmedLogoutHandler({
    getCurrentSessionToken: async () => "session-token-secret",
    callBetterAuthSignOut: async () => new Response(JSON.stringify({ success: true }), {
      headers: { "set-cookie": "better-auth.session_token=; Max-Age=0" },
    }),
    hasSessionToken: async () => true,
  });

  const response = await handler(new Request("https://example.test/api/auth/logout", { method: "POST" }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("set-cookie"), null, "the browser must retain its token when invalidation was not confirmed");
  assert.match((await response.json()).message, /could not be confirmed/i);
});

test("logout fails safely when session lookup or post-delete confirmation is unavailable", async () => {
  const lookupFailure = createConfirmedLogoutHandler({
    getCurrentSessionToken: async () => { throw new Error("database unavailable"); },
    callBetterAuthSignOut: async () => new Response(null),
    hasSessionToken: async () => false,
  });
  const lookupResponse = await lookupFailure(new Request("https://example.test/api/auth/logout", { method: "POST" }));
  assert.equal(lookupResponse.status, 503);

  const confirmationFailure = createConfirmedLogoutHandler({
    getCurrentSessionToken: async () => "session-token-secret",
    callBetterAuthSignOut: async () => new Response(JSON.stringify({ success: true })),
    hasSessionToken: async () => { throw new Error("database unavailable"); },
  });
  const confirmationResponse = await confirmationFailure(new Request("https://example.test/api/auth/logout", { method: "POST" }));
  assert.equal(confirmationResponse.status, 503);
});
