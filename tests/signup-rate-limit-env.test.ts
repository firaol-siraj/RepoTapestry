import test from "node:test";
import assert from "node:assert/strict";
import { EnvConfigurationError, validateAuthTrustedProxies, validateLoginRateLimitEnv, validateSignupRateLimitEnv } from "../src/lib/env";

test("signup rate-limit configuration has environment-driven defaults", () => {
  assert.deepEqual(validateSignupRateLimitEnv(undefined, undefined, undefined), {
    emailMax: 5,
    ipMax: 25,
    windowSeconds: 60,
  });
  assert.deepEqual(validateSignupRateLimitEnv("3", "18", "120"), {
    emailMax: 3,
    ipMax: 18,
    windowSeconds: 120,
  });
});

test("signup rate-limit configuration rejects invalid or unsafe values", () => {
  assert.throws(() => validateSignupRateLimitEnv("0", undefined, undefined), EnvConfigurationError);
  assert.throws(() => validateSignupRateLimitEnv(undefined, "nope", undefined), EnvConfigurationError);
  assert.throws(() => validateSignupRateLimitEnv(undefined, undefined, "90000"), EnvConfigurationError);
});

test("login rate-limit configuration has independent environment-driven defaults and validation", () => {
  assert.deepEqual(validateLoginRateLimitEnv(undefined, undefined, undefined), {
    emailMax: 10,
    ipMax: 30,
    windowSeconds: 60,
  });
  assert.deepEqual(validateLoginRateLimitEnv("4", "40", "90"), {
    emailMax: 4,
    ipMax: 40,
    windowSeconds: 90,
  });
  assert.throws(() => validateLoginRateLimitEnv("0", undefined, undefined), EnvConfigurationError);
});

test("trusted auth proxy configuration accepts IPs and CIDRs and rejects malformed entries", () => {
  assert.deepEqual(validateAuthTrustedProxies(undefined), []);
  assert.deepEqual(validateAuthTrustedProxies("10.0.0.10, 2001:db8::/32,10.0.0.10"), ["10.0.0.10", "2001:db8::/32"]);
  assert.throws(() => validateAuthTrustedProxies("10.0.0.10,,10.0.0.11"), EnvConfigurationError);
  assert.throws(() => validateAuthTrustedProxies("proxy.internal"), EnvConfigurationError);
  assert.throws(() => validateAuthTrustedProxies("10.0.0.0/33"), EnvConfigurationError);
});
