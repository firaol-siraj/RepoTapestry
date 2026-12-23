import test from "node:test";
import assert from "node:assert/strict";

Reflect.set(process.env, "NODE_ENV", "production");
process.env.DATABASE_URL = "postgresql://codexscratch@127.0.0.1:16543/repotapestry_auth_scratch";
process.env.BETTER_AUTH_SECRET = "auth-cookie-security-test-secret-at-least-32-chars";
process.env.BETTER_AUTH_URL = "https://auth.example.test";
process.env.RESEND_API_KEY = "";
process.env.EMAIL_FROM = "";

test("production Better Auth session cookie is HTTP-only, Secure, and SameSite=Lax", async () => {
  const { getAuth } = await import("../src/lib/auth");
  const context = await getAuth().$context;
  const attributes = context.authCookies.sessionToken.attributes;

  assert.equal(attributes.httpOnly, true);
  assert.equal(attributes.secure, true);
  assert.equal(attributes.sameSite, "lax");
});
