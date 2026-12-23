import test from "node:test";
import assert from "node:assert/strict";
import type { ServerEnv } from "../src/lib/env";
import { authEmailDeliveryAvailable } from "../src/lib/services/invitation-email-service";

function deliveryEnv(nodeEnv: ServerEnv["nodeEnv"], email: ServerEnv["email"]): ServerEnv {
  return {
    nodeEnv,
    databaseUrl: "postgresql://unused:unused@127.0.0.1:16543/unused",
    betterAuthSecret: "not-used-by-email-availability-tests",
    betterAuthUrl: "http://localhost:3000",
    appUrl: "http://localhost:3000",
    githubOAuth: null,
    snapshotStorageDir: "/tmp/unused",
    email,
    signupRateLimit: { emailMax: 5, ipMax: 25, windowSeconds: 60 },
    loginRateLimit: { emailMax: 10, ipMax: 30, windowSeconds: 60 },
    authTrustedProxies: [],
  };
}

test("email/password signup delivery is available for a configured provider and the development console sender", () => {
  assert.equal(authEmailDeliveryAvailable(deliveryEnv("production", { resendApiKey: "key", from: "auth@example.test" })), true);
  assert.equal(authEmailDeliveryAvailable(deliveryEnv("development", null)), true);
});

test("email/password signup delivery is unavailable in production without a configured sender", () => {
  assert.equal(authEmailDeliveryAvailable(deliveryEnv("production", null)), false);
});
