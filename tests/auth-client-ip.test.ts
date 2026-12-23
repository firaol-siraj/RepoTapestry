import assert from "node:assert/strict";
import test from "node:test";
import { resolveAuthClientIp } from "../src/lib/auth/client-ip";

test("production IP attribution rejects forwarded headers until trusted proxies are configured", () => {
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.10" }), {
    nodeEnv: "production",
    authTrustedProxies: [],
  }), null);
});

test("production IP attribution takes the first untrusted hop behind configured proxies", () => {
  const config = { nodeEnv: "production" as const, authTrustedProxies: ["10.0.0.0/24"] };
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.10" }), config), "198.51.100.7");
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "203.0.113.4, 198.51.100.7, 10.0.0.10" }), config), "198.51.100.7");
});

test("production attribution rejects untrusted direct and malformed forwarded headers", () => {
  const config = { nodeEnv: "production" as const, authTrustedProxies: ["10.0.0.0/24"] };
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "203.0.113.4" }), config), null);
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "203.0.113.4,198.51.100.7" }), config), null);
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "203.0.113.4, not-an-ip, 10.0.0.10" }), config), null);
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "203.0.113.4, , 10.0.0.10" }), config), null);
});

test("development keeps local IP resolution for a single valid test header", () => {
  assert.equal(resolveAuthClientIp(new Headers({ "x-forwarded-for": "192.0.2.44" }), {
    nodeEnv: "development",
    authTrustedProxies: [],
  }), "192.0.2.44");
});
