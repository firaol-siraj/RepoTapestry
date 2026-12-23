import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client";
import { Pool } from "pg";
import { getDatabaseEnv } from "../../src/lib/env";
import {
  createAuthLoginLimiter,
  createAuthSignupLimiter,
  createPostgresSignupRateLimitStore,
} from "../../src/lib/auth/signup-limiter";

const secret = "postgres-auth-limit-integration-secret";
const config = { emailMax: 2, ipMax: 3, windowSeconds: 60 } as const;
const cleanupKeys = new Set<string>();

let poolA: Pool;
let poolB: Pool;
let prismaA: PrismaClient;
let prismaB: PrismaClient;

function bucketKey(flow: "signup" | "login", keyScope: "email" | "ip", value: string): string {
  const digest = createHmac("sha256", secret).update(`${flow}\0${keyScope}\0${value.trim().toLowerCase()}`).digest("hex");
  const key = `${flow}:${keyScope}:${digest}`;
  cleanupKeys.add(key);
  return key;
}

function trackKeys(flow: "signup" | "login", email: string, ipAddress: string): void {
  cleanupKeys.add(bucketKey(flow, "email", email));
  cleanupKeys.add(bucketKey(flow, "ip", ipAddress));
}

before(async () => {
  const { databaseUrl } = getDatabaseEnv();
  poolA = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 5000 });
  poolB = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 5000 });
  prismaA = new PrismaClient({ adapter: new PrismaPg(poolA) });
  prismaB = new PrismaClient({ adapter: new PrismaPg(poolB) });
  await prismaA.$queryRaw`SELECT 1`;
});

after(async () => {
  if (prismaA) {
    if (cleanupKeys.size > 0) {
      await prismaA.$executeRawUnsafe(
        `DELETE FROM "AuthSignupRateLimit" WHERE "key" = ANY($1::text[])`,
        [...cleanupKeys],
      ).catch(() => undefined);
    }
    await prismaA.$disconnect();
  }
  await prismaB?.$disconnect();
  await poolA?.end();
  await poolB?.end();
});

it("shares login email and IP limits across separate PostgreSQL-backed limiter instances", async () => {
  const email = `login-rate-${randomUUID()}@example.test`;
  const ipAddress = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  const processA = createAuthLoginLimiter(createPostgresSignupRateLimitStore(prismaA), secret, config);
  const processB = createAuthLoginLimiter(createPostgresSignupRateLimitStore(prismaB), secret, config);

  trackKeys("login", email, ipAddress);
  trackKeys("login", email, "198.51.100.220");
  trackKeys("login", email, "198.51.100.221");
  assert.equal(await processA(email, ipAddress), true);
  assert.equal(await processB(email, "198.51.100.220"), true);
  assert.equal(await processA(email, "198.51.100.221"), false, "login email counter is shared by both clients");

  const secondIpEmail = `login-ip-rate-${randomUUID()}@example.test`;
  const thirdIpEmail = `login-ip-rate-${randomUUID()}@example.test`;
  const blockedIpEmail = `login-ip-rate-${randomUUID()}@example.test`;
  trackKeys("login", secondIpEmail, ipAddress);
  trackKeys("login", thirdIpEmail, ipAddress);
  trackKeys("login", blockedIpEmail, ipAddress);
  assert.equal(await processB(secondIpEmail, ipAddress), true);
  assert.equal(await processA(thirdIpEmail, ipAddress), true);
  assert.equal(await processB(blockedIpEmail, ipAddress), false, "login IP counter is shared by both clients");
});

it("keeps signup and login counters independent in the same PostgreSQL table", async () => {
  const email = `scope-rate-${randomUUID()}@example.test`;
  const ipAddress = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  const processA = createAuthSignupLimiter(createPostgresSignupRateLimitStore(prismaA), secret, config);
  const processB = createAuthSignupLimiter(createPostgresSignupRateLimitStore(prismaB), secret, config);
  const loginA = createAuthLoginLimiter(createPostgresSignupRateLimitStore(prismaA), secret, config);
  const loginB = createAuthLoginLimiter(createPostgresSignupRateLimitStore(prismaB), secret, config);

  trackKeys("signup", email, ipAddress);
  trackKeys("signup", email, "198.51.100.220");
  trackKeys("signup", email, "198.51.100.221");
  trackKeys("login", email, ipAddress);
  trackKeys("login", email, "198.51.100.220");
  trackKeys("login", email, "198.51.100.221");
  assert.equal(await processA(email, ipAddress), true);
  assert.equal(await processB(email, "198.51.100.220"), true);
  assert.equal(await processA(email, "198.51.100.221"), false, "the email counter is shared by both clients");

  assert.equal(await loginA(email, ipAddress), true, "signup attempts do not consume the login allowance");
  assert.equal(await loginB(email, "198.51.100.220"), true);
  assert.equal(await loginA(email, "198.51.100.221"), false, "login has its own independently shared email counter");

  const secondIpEmail = `signup-ip-rate-${randomUUID()}@example.test`;
  trackKeys("signup", secondIpEmail, ipAddress);
  assert.equal(await processB(secondIpEmail, ipAddress), true);
  const thirdIpEmail = `signup-ip-rate-${randomUUID()}@example.test`;
  trackKeys("signup", thirdIpEmail, ipAddress);
  assert.equal(await processA(thirdIpEmail, ipAddress), true);
  const blockedIpEmail = `signup-ip-rate-${randomUUID()}@example.test`;
  trackKeys("signup", blockedIpEmail, ipAddress);
  assert.equal(await processB(blockedIpEmail, ipAddress), false, "the IP counter is shared by both clients");

  const loginSecondIpEmail = `login-ip-rate-${randomUUID()}@example.test`;
  const loginThirdIpEmail = `login-ip-rate-${randomUUID()}@example.test`;
  const loginBlockedIpEmail = `login-ip-rate-${randomUUID()}@example.test`;
  trackKeys("login", loginSecondIpEmail, ipAddress);
  trackKeys("login", loginThirdIpEmail, ipAddress);
  trackKeys("login", loginBlockedIpEmail, ipAddress);
  assert.equal(await loginB(loginSecondIpEmail, ipAddress), true, "signup IP attempts do not consume login IP allowance");
  assert.equal(await loginA(loginThirdIpEmail, ipAddress), true);
  assert.equal(await loginB(loginBlockedIpEmail, ipAddress), false, "login IP limit is still enforced independently");
});

it("atomically caps concurrent login requests from two independent PostgreSQL clients", async () => {
  const processA = createAuthLoginLimiter(createPostgresSignupRateLimitStore(prismaA), secret, config);
  const processB = createAuthLoginLimiter(createPostgresSignupRateLimitStore(prismaB), secret, config);
  const email = `concurrent-login-${randomUUID()}@example.test`;
  const emailAttempts = Array.from({ length: 12 }, (_, index) => {
    const ip = `198.51.100.${index + 1}`;
    trackKeys("login", email, ip);
    return (index % 2 === 0 ? processA : processB)(email, ip);
  });
  const emailResults = await Promise.all(emailAttempts);
  assert.equal(emailResults.filter(Boolean).length, config.emailMax, "concurrent email attempts did not exceed the configured cap");

  const sharedIp = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
  const ipAttempts = Array.from({ length: 12 }, (_, index) => {
    const uniqueEmail = `concurrent-ip-${randomUUID()}@example.test`;
    trackKeys("login", uniqueEmail, sharedIp);
    return (index % 2 === 0 ? processA : processB)(uniqueEmail, sharedIp);
  });
  const ipResults = await Promise.all(ipAttempts);
  assert.equal(ipResults.filter(Boolean).length, config.ipMax, "concurrent IP attempts did not exceed the configured cap");
});
