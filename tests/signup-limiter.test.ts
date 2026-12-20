import test from "node:test";
import assert from "node:assert/strict";
import { consumeAuthEmailLimit, resetAuthEmailLimitsForTests } from "../src/lib/auth/signup-limiter";

test("signup email bucket allows five attempts in the window and then resets", () => {
  resetAuthEmailLimitsForTests();
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(consumeAuthEmailLimit("sign-up", "A@example.com", 1000), true);
  assert.equal(consumeAuthEmailLimit("sign-up", "a@example.com", 1000), false);
  assert.equal(consumeAuthEmailLimit("sign-up", "a@example.com", 61_001), true);
});

test("sign-in email bucket has a separate ten attempt limit", () => {
  resetAuthEmailLimitsForTests();
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal(consumeAuthEmailLimit("sign-in", "a@example.com", 1000), true);
  assert.equal(consumeAuthEmailLimit("sign-in", "a@example.com", 1000), false);
});
