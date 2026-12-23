import test from "node:test";
import assert from "node:assert/strict";
import {
  createAuthLoginLimiter,
  createAuthSignupLimiter,
  type SignupRateLimitStore,
  AuthRateLimitStoreUnavailableError,
} from "../src/lib/auth/signup-limiter";

class SharedCounterStore implements SignupRateLimitStore {
  private readonly buckets = new Map<string, { count: number; expiresAt: number }>();

  async increment(keys: readonly string[], now: Date, windowSeconds: number): Promise<readonly number[]> {
    return keys.map((key) => {
      const current = this.buckets.get(key);
      if (!current || current.expiresAt <= now.getTime()) {
        this.buckets.set(key, { count: 1, expiresAt: now.getTime() + windowSeconds * 1000 });
        return 1;
      }
      current.count += 1;
      return current.count;
    });
  }
}

const config = { emailMax: 2, ipMax: 3, windowSeconds: 60 } as const;

test("separate signup limiter instances share email and IP counters through their shared store", async () => {
  const sharedStore = new SharedCounterStore();
  const clock = () => new Date(1_000);
  const processA = createAuthSignupLimiter(sharedStore, "a-secret-for-test-only", config, clock);
  const processB = createAuthSignupLimiter(sharedStore, "a-secret-for-test-only", config, clock);

  assert.equal(await processA("a@example.test", "192.0.2.10"), true);
  assert.equal(await processB("a@example.test", "192.0.2.11"), true);
  assert.equal(await processA("a@example.test", "192.0.2.12"), false, "email limit is shared across instances");

  assert.equal(await processB("b@example.test", "192.0.2.20"), true);
  assert.equal(await processA("c@example.test", "192.0.2.20"), true);
  assert.equal(await processB("d@example.test", "192.0.2.20"), true);
  assert.equal(await processA("e@example.test", "192.0.2.20"), false, "IP limit is shared across instances");
});

test("signup limiter fails closed if shared storage is unavailable", async () => {
  const limiter = createAuthSignupLimiter(
    { increment: async () => { throw new Error("database unavailable"); } },
    "a-secret-for-test-only",
    config,
  );
  await assert.rejects(limiter("a@example.test", "192.0.2.1"), AuthRateLimitStoreUnavailableError);
});

test("login uses independent normalized email and IP buckets that expire", async () => {
  const sharedStore = new SharedCounterStore();
  let now = 1_000;
  const limiter = createAuthLoginLimiter(sharedStore, "a-secret-for-test-only", config, () => new Date(now));

  assert.equal(await limiter(" A@Example.test ", "192.0.2.1"), true);
  assert.equal(await limiter("a@example.test", "192.0.2.2"), true);
  assert.equal(await limiter("A@example.test", "192.0.2.3"), false, "normalized email limit applies across casing and whitespace");

  assert.equal(await limiter("b@example.test", "192.0.2.20"), true);
  assert.equal(await limiter("c@example.test", "192.0.2.20"), true);
  assert.equal(await limiter("d@example.test", "192.0.2.20"), true);
  assert.equal(await limiter("e@example.test", "192.0.2.20"), false, "IP limit applies independently of email");

  now += 61_000;
  assert.equal(await limiter("a@example.test", "192.0.2.1"), true, "attempt window expiry clears the lockout");
});

test("login attempts count by IP when the supplied email is malformed or missing", async () => {
  const sharedStore = new SharedCounterStore();
  const limiter = createAuthLoginLimiter(sharedStore, "a-secret-for-test-only", config, () => new Date(1_000));
  assert.equal(await limiter(null, "192.0.2.99"), true);
  assert.equal(await limiter("", "192.0.2.99"), true);
  assert.equal(await limiter(null, "192.0.2.99"), true);
  assert.equal(await limiter(null, "192.0.2.99"), false);
});

test("signup and login limits use separate namespaces", async () => {
  const sharedStore = new SharedCounterStore();
  const clock = () => new Date(1_000);
  const signup = createAuthSignupLimiter(sharedStore, "a-secret-for-test-only", config, clock);
  const login = createAuthLoginLimiter(sharedStore, "a-secret-for-test-only", config, clock);

  assert.equal(await signup("a@example.test", "192.0.2.1"), true);
  assert.equal(await signup("a@example.test", "192.0.2.2"), true);
  assert.equal(await signup("a@example.test", "192.0.2.3"), false, "signup limit is enforced");
  assert.equal(await login("a@example.test", "192.0.2.1"), true, "signup counts do not consume login allowance");
  assert.equal(await login("a@example.test", "192.0.2.2"), true);
  assert.equal(await login("a@example.test", "192.0.2.3"), false, "login limit is enforced separately");
});
