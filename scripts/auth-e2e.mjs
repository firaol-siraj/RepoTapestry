import { createHash, createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, mkdir, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { chromium } from "playwright";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = path.join(os.tmpdir(), `repotapestry-auth-e2e-${process.pid}`);
const port = 3178;
const baseUrl = `http://localhost:${port}`;
const databaseUrl = process.env.AUTH_E2E_DATABASE_URL ?? "postgresql://codexscratch@127.0.0.1:16543/repotapestry_auth_scratch";
if (new URL(databaseUrl).port === "5432") throw new Error("AUTH_E2E_DATABASE_URL must point to a scratch database, never localhost:5432.");
const secret = "auth-e2e-only-secret-that-is-long-enough-to-pass-validation";
const results = [];
const runtimeErrors = [];
let server;
let serverLog = "";
let browser;
let browserContextSequence = 0;
const db = new Pool({ connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 5000 });

async function record(name, action) {
  try {
    await action();
    results.push({ name, passed: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForServer() {
  const start = Date.now();
  while (Date.now() - start < 120_000) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`Next.js e2e server exited before becoming ready.\n${serverLog}`);
    try {
      const response = await fetch(`${baseUrl}/sign-in`);
      if (response.status === 200 || response.status === 307 || response.status === 308) {
        const signupResponse = await fetch(`${baseUrl}/sign-up`);
        if (signupResponse.status === 200) return;
      }
    } catch {}
    await delay(500);
  }
  throw new Error(`Next.js e2e server did not become ready within 120 seconds.\n${serverLog}`);
}

async function gotoWithRetry(page, url, options) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await page.goto(url, options);
    } catch (error) {
      lastError = error;
      if (!String(error).includes("ERR_NETWORK_IO_SUSPENDED") || attempt === 2) throw error;
      await delay(500 * (attempt + 1));
    }
  }
  throw lastError;
}

async function waitForLog(pattern, timeoutMs = 15_000, fromOffset = 0) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const globalPattern = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let match;
    let latest = null;
    while ((match = globalPattern.exec(serverLog.slice(fromOffset))) !== null) latest = match;
    if (latest) return latest;
    await delay(100);
  }
  throw new Error(`Expected development email was not logged.\n${serverLog.slice(-4_000)}`);
}

function newBrowserContext() {
  browserContextSequence += 1;
  const octet = (browserContextSequence % 200) + 1;
  return browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": `203.0.113.${octet}` } });
}

async function fillSignUp(page, { name, email, password, confirmPassword = password }) {
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("textbox", { name: "Confirm password" }).fill(confirmPassword);
}

async function seedInvitation(token, email) {
  const workspaceId = `ws_auth_e2e_${process.pid}`;
  const invitationId = `inv_auth_e2e_${process.pid}`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await db.query(
    `INSERT INTO "Workspace" ("id", "name", "slug", "description", "createdAt", "updatedAt") VALUES ($1, $2, $3, '', NOW(), NOW())`,
    [workspaceId, "Auth E2E Workspace", `auth-e2e-${process.pid}`],
  );
  await db.query(
    `INSERT INTO "WorkspaceInvitation" ("id", "workspaceId", "emailNormalized", "role", "tokenHash", "status", "expiresAt", "createdAt") VALUES ($1, $2, $3, 'MEMBER', $4, 'PENDING', NOW() + INTERVAL '1 day', NOW())`,
    [invitationId, workspaceId, email, tokenHash],
  );
  return workspaceId;
}

async function clearLoginEmailLimit(email) {
  const digest = createHmac("sha256", secret)
    .update(`login\0email\0${email.trim().toLowerCase()}`)
    .digest("hex");
  await db.query(
    `DELETE FROM "AuthSignupRateLimit" WHERE "key" = $1 OR "key" LIKE 'login:ip:%'`,
    [`login:email:${digest}`],
  );
}

async function main() {
  await rm(tempRoot, { recursive: true, force: true });
  await mkdir(tempRoot, { recursive: true });
  await cp(path.join(projectRoot, "src"), path.join(tempRoot, "src"), { recursive: true });
  await cp(path.join(projectRoot, "public"), path.join(tempRoot, "public"), { recursive: true });
  await symlink(path.join(projectRoot, "prisma"), path.join(tempRoot, "prisma"), "dir");
  for (const entry of ["package.json", "next.config.ts", "tsconfig.json", "postcss.config.mjs", "eslint.config.mjs", "next-env.d.ts"]) {
    try {
      await symlink(path.join(projectRoot, entry), path.join(tempRoot, entry), "file");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  await symlink(path.join(projectRoot, "node_modules"), path.join(tempRoot, "node_modules"), "dir");

  server = spawn(process.execPath, [path.join(projectRoot, "node_modules/next/dist/bin/next"), "dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: tempRoot,
    env: {
      ...process.env,
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: baseUrl,
      SNAPSHOT_STORAGE_DIR: path.join(os.tmpdir(), `repotapestry-auth-e2e-snapshots-${process.pid}`),
      GITHUB_CLIENT_ID: "auth-e2e-mock-client",
      GITHUB_CLIENT_SECRET: "auth-e2e-mock-secret",
      TERMS_URL: "",
      PRIVACY_URL: "",
      RESEND_API_KEY: "",
      EMAIL_FROM: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => { serverLog += chunk.toString(); });
  server.stderr.on("data", (chunk) => { serverLog += chunk.toString(); });

  await waitForServer();
  browser = await chromium.launch({ headless: true });
  const signupEmail = `auth-e2e-${process.pid}@example.test`;
  const signupPassword = "SecurePass7x";
  const browserErrors = [];
  const newPage = async (context) => {
    const page = await context.newPage();
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (/Failed to load resource: the server responded with a status of (400|401|403|409|422|429)/.test(text)) return;
      browserErrors.push(text);
    });
    return page;
  };

  await record("weak password is rejected by server", async () => {
    const response = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ name: "Weak Password", email: `weak-${process.pid}@example.test`, password: "lowercase1" }),
    });
    const body = await response.json();
    assert(response.status >= 400 && response.status < 500, `expected 4xx, received ${response.status}`);
    assert(String(body.message ?? body.error ?? "").toLowerCase().includes("uppercase"), `unexpected policy response ${JSON.stringify(body)}`);
  });

  await record("malformed email and invalid signup input are rejected by the Better Auth API hook", async () => {
    const cases = [
      { email: "not-an-email", name: "Valid Name", password: signupPassword },
      { email: `invalid-name-${process.pid}@example.test`, name: "   ", password: signupPassword },
    ];
    for (const input of cases) {
      const response = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": `192.0.2.${30 + cases.indexOf(input)}` },
        body: JSON.stringify(input),
      });
      const body = await response.json().catch(() => ({}));
      assert(response.status >= 400 && response.status < 500, `invalid signup input returned ${response.status}`);
      assert(!String(body.message ?? "").includes("Prisma"), "validation exposed database details");
    }
    const malformedEmailCount = await db.query(`SELECT COUNT(*)::int AS count FROM "User" WHERE "email" = 'not-an-email'`);
    assert(malformedEmailCount.rows[0].count === 0, "malformed email created a user");
  });

  const context = await newBrowserContext();
  const signupPage = await newPage(context);
  await record("keyboard-only signup verifies the email and reaches first-run workspace setup", async () => {
    await gotoWithRetry(signupPage, `${baseUrl}/sign-up`, { waitUntil: "networkidle" });
    // `networkidle` can precede React hydration in a cold Next.js dev server.
    // The native form would otherwise submit GET query parameters on Enter.
    await signupPage.waitForTimeout(1_000);
    await signupPage.keyboard.press("Tab");
    assert(await signupPage.evaluate(() => document.activeElement?.id) === "auth-name", "first tab did not focus full name");
    await signupPage.keyboard.type("Auth E2E User");
    await signupPage.keyboard.press("Tab");
    assert(await signupPage.evaluate(() => document.activeElement?.id) === "auth-email", "tab did not focus work email");
    await signupPage.keyboard.type(signupEmail);
    await signupPage.keyboard.press("Tab");
    assert(await signupPage.evaluate(() => document.activeElement?.id) === "auth-password", "tab did not focus password");
    await signupPage.keyboard.type(signupPassword);
    await signupPage.keyboard.press("Tab");
    await signupPage.keyboard.press("Tab");
    assert(await signupPage.evaluate(() => document.activeElement?.id) === "auth-confirm-password", "tab sequence did not reach confirmation");
    await signupPage.keyboard.type(signupPassword);
    await signupPage.keyboard.press("Tab");
    await signupPage.keyboard.press("Tab");
    assert(await signupPage.evaluate(() => document.activeElement?.textContent?.includes("Create account")), "tab sequence did not reach submit");
    await signupPage.keyboard.press("Enter");
    await signupPage.waitForURL((url) => url.pathname === "/verify-email", { timeout: 30_000 });
    const preVerificationSession = await signupPage.evaluate(async () => {
      const response = await fetch("/api/auth/get-session", { credentials: "same-origin" });
      return response.json();
    });
    assert(!preVerificationSession?.user, "signup created an authenticated session before verification");
    const unverifiedSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "192.0.2.81" },
      body: JSON.stringify({ email: signupEmail, password: signupPassword }),
    });
    const unverifiedBody = await unverifiedSignIn.json().catch(() => ({}));
    assert(unverifiedSignIn.status === 403 && unverifiedBody.code === "EMAIL_NOT_VERIFIED", `unverified sign-in was not rejected safely: ${unverifiedSignIn.status} ${JSON.stringify(unverifiedBody)}`);
    assert(!unverifiedSignIn.headers.get("set-cookie")?.includes("session_token"), "unverified sign-in returned a session cookie");
    const afterRejectedSignIn = await fetch(`${baseUrl}/api/auth/get-session`, { headers: { cookie: unverifiedSignIn.headers.get("set-cookie") ?? "" } }).then((response) => response.json());
    assert(!afterRejectedSignIn?.user, "unverified sign-in established a session");
    const creationEvent = await db.query(
      `SELECT COUNT(*)::int AS count FROM "AuthEvent" e JOIN "User" u ON u."id" = e."userId" WHERE u."email" = $1 AND e."type" = 'ACCOUNT_CREATED'`,
      [signupEmail],
    );
    assert(creationEvent.rows[0].count === 1, "signup did not record account creation before email verification");
    const otpMatch = await waitForLog(new RegExp(`Verification code to ${signupEmail.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}: (\\d{6})`));
    for (const [index, digit] of otpMatch[1].split("").entries()) {
      await signupPage.getByLabel(`Verification code digit ${index + 1}`).fill(digit);
    }
    await signupPage.getByRole("button", { name: "Verify email" }).click();
    await signupPage.waitForURL((url) => url.pathname === "/auth/welcome", { timeout: 30_000 });
    const verifiedSession = await signupPage.evaluate(async () => {
      const response = await fetch("/api/auth/get-session", { credentials: "same-origin" });
      return response.json();
    });
    assert(verifiedSession?.user?.email === signupEmail, "email verification did not authenticate the account");
    assert(await signupPage.getByRole("heading", { name: /all set/i }).count() === 1, "verified account welcome page did not render");
    await signupPage.getByRole("link", { name: "Continue to RepoTapestry" }).click();
    await signupPage.waitForURL((url) => url.pathname === "/workspaces", { timeout: 30_000 });
    assert(await signupPage.getByRole("heading", { name: "Create your first workspace" }).count() === 1, "verified account did not reach first-run workspace setup");
    assert(await signupPage.getByText("A workspace holds your repositories, team members and investigations.").count() === 1, "first-run workspace explanation did not render");
  });

  await record("signup writes account-created and email-sign-in events", async () => {
    const rows = await db.query(
      `SELECT type, COUNT(*)::int AS count FROM "AuthEvent" e JOIN "User" u ON u."id" = e."userId" WHERE u."email" = $1 GROUP BY type`,
      [signupEmail],
    );
    const counts = Object.fromEntries(rows.rows.map((row) => [row.type, row.count]));
    assert(counts.ACCOUNT_CREATED === 1, `ACCOUNT_CREATED count was ${counts.ACCOUNT_CREATED ?? 0}`);
    assert(counts.SIGNED_IN_EMAIL === 1, `SIGNED_IN_EMAIL count was ${counts.SIGNED_IN_EMAIL ?? 0}`);
    const user = await db.query(`SELECT "emailVerified" FROM "User" WHERE "email" = $1`, [signupEmail]);
    assert(user.rows.length === 1 && user.rows[0].emailVerified === true, "email verification did not persist");
  });

  await record("signup client rejects a weak password and a mismatch", async () => {
    const validationContext = await newBrowserContext();
    const page = await newPage(validationContext);
    await page.goto(`${baseUrl}/sign-up`, { waitUntil: "networkidle" });
    await fillSignUp(page, { name: "Validation User", email: `validation-${process.pid}@example.test`, password: "weak", confirmPassword: "different" });
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByText("Use at least 8 characters.", { exact: true }).waitFor();
    await page.getByText("Passwords do not match.", { exact: true }).waitFor();
    await validationContext.close();
  });

  await record("duplicate email displays the approved sign-in message", async () => {
    const duplicateContext = await newBrowserContext();
    const page = await newPage(duplicateContext);
    await page.goto(`${baseUrl}/sign-up`, { waitUntil: "networkidle" });
    await fillSignUp(page, { name: "Duplicate User", email: signupEmail.toUpperCase(), password: signupPassword });
    const responsePromise = page.waitForResponse((response) => response.url().includes("/api/auth/sign-up/email"), { timeout: 10_000 });
    await page.getByRole("button", { name: "Create account" }).click();
    const response = await responsePromise;
    const responseBody = await response.json().catch(() => ({}));
    assert(response.status() >= 400, `duplicate signup unexpectedly succeeded: HTTP ${response.status()} ${JSON.stringify(responseBody)}`);
    const banner = page.locator(".auth-error-banner");
    await banner.filter({ hasText: "An account with this email already exists. Sign in instead." }).waitFor({ timeout: 10_000 });
    const actual = await banner.innerText();
    assert(actual === "An account with this email already exists. Sign in instead.", `duplicate email message differed: ${JSON.stringify(actual)}`);
    await duplicateContext.close();
  });

  await record("signup email limiter returns 429 after five attempts", async () => {
    const limitedEmail = `limited-${process.pid}@example.test`;
    for (let index = 0; index < 5; index += 1) {
      const response = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": `192.0.2.${index + 10}` },
        body: JSON.stringify({ name: "Rate Limit User", email: limitedEmail, password: signupPassword }),
      });
      if (index < 5) assert(response.status !== 429, `attempt ${index + 1} was already rate limited`);
    }
    const blocked = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "192.0.2.20" },
      body: JSON.stringify({ name: "Rate Limit User", email: limitedEmail, password: signupPassword }),
    });
    assert(blocked.status === 429, `expected 429 after five attempts, received ${blocked.status}`);
  });

  await record("simultaneous duplicate registrations create one user and return a safe loser response", async () => {
    const duplicateEmail = `concurrent-duplicate-${process.pid}@example.test`;
    const submit = (ip) => fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": ip },
      body: JSON.stringify({ name: "Concurrent Duplicate", email: duplicateEmail, password: signupPassword }),
    }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => ({})) }));
    const responses = await Promise.all([submit("192.0.2.60"), submit("192.0.2.61")]);
    assert(responses.filter((response) => response.status >= 200 && response.status < 300).length === 1, JSON.stringify(responses));
    const loser = responses.find((response) => response.status < 200 || response.status >= 300);
    assert(loser && loser.status === 422, `unexpected duplicate loser response ${JSON.stringify(loser)}`);
    assert(!JSON.stringify(loser.body).match(/prisma|unique constraint|P2002|database/i), `loser response exposed database details: ${JSON.stringify(loser.body)}`);
    const created = await db.query(`SELECT COUNT(*)::int AS count FROM "User" WHERE "email" = $1`, [duplicateEmail]);
    assert(created.rows[0].count === 1, `expected one user, found ${created.rows[0].count}`);
  });

  await record("unknown and incorrect sign-in credentials share one message", async () => {
    const loginContext = await newBrowserContext();
    const page = await newPage(loginContext);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(`absent-${process.pid}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("IncorrectPass7");
    await page.getByRole("button", { name: "Sign in" }).click();
    const banner = page.locator(".auth-error-banner");
    await banner.filter({ hasText: "Incorrect email or password." }).waitFor();
    const absentMessage = await banner.innerText();
    await clearLoginEmailLimit(signupEmail);
    await page.getByLabel("Email address").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill("IncorrectPass7");
    await page.getByRole("button", { name: "Sign in" }).click();
    await banner.filter({ hasText: absentMessage }).waitFor();
    assert(absentMessage === "Incorrect email or password.", `unknown account message was ${JSON.stringify(absentMessage)}`);
    assert(await banner.innerText() === absentMessage, "existing account failure differed from unknown account failure");
    await loginContext.close();
  });

  await record("shared login email limit returns 429 after the configured ten attempts", async () => {
    const limitedEmail = `limited-login-${process.pid}@example.test`;
    for (let index = 0; index < 10; index += 1) {
      const response = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": `198.51.100.${index + 20}` },
        body: JSON.stringify({ email: limitedEmail, password: "IncorrectPass7" }),
      });
      assert(response.status !== 429, `login email was rate limited on allowed attempt ${index + 1}`);
    }
    const blocked = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.40" },
      body: JSON.stringify({ email: limitedEmail, password: "IncorrectPass7" }),
    });
    assert(blocked.status === 429, `expected shared email limit to return 429, received ${blocked.status}`);
  });

  await record("login fails closed with service unavailable when PostgreSQL limiter storage is unavailable", async () => {
    await db.query(`ALTER TABLE "AuthSignupRateLimit" RENAME TO "AuthSignupRateLimitUnavailableForTest"`);
    try {
      const response = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "203.0.113.211" },
        body: JSON.stringify({ email: `store-failure-${process.pid}@example.test`, password: "IncorrectPass7" }),
      });
      const body = await response.json().catch(() => ({}));
      assert(response.status === 503, `expected fail-closed 503, received ${response.status} ${JSON.stringify(body)}`);
      assert(!JSON.stringify(body).match(/prisma|relation|database|P2021/i), "storage error leaked to the client");
    } finally {
      await db.query(`ALTER TABLE "AuthSignupRateLimitUnavailableForTest" RENAME TO "AuthSignupRateLimit"`);
    }
  });

  await record("valid email sign-in works and already-signed-in pages redirect", async () => {
    const seededUser = await db.query(`SELECT id FROM "User" WHERE email = $1`, [signupEmail]);
    assert(seededUser.rows.length === 1, "verified test account was not found");
    const workspaceId = `ws_auth_dashboard_${process.pid}`;
    await db.query(
      `INSERT INTO "Workspace" ("id", "name", "slug", "description", "createdAt", "updatedAt") VALUES ($1, $2, $3, '', NOW(), NOW())`,
      [workspaceId, "Auth Dashboard Workspace", `auth-dashboard-${process.pid}`],
    );
    await db.query(
      `INSERT INTO "WorkspaceMember" ("id", "workspaceId", "userId", "role", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'OWNER', NOW(), NOW())`,
      [`member_auth_dashboard_${process.pid}`, workspaceId, seededUser.rows[0].id],
    );
    const loginContext = await newBrowserContext();
    const page = await newPage(loginContext);
    await clearLoginEmailLimit(signupEmail);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill(signupPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    const sessionCookie = (await loginContext.cookies(baseUrl)).find((cookie) => cookie.name.endsWith("session_token"));
    assert(sessionCookie?.httpOnly === true && sessionCookie.sameSite === "Lax", `session cookie lacks HTTP-only/SameSite=Lax attributes: ${JSON.stringify(sessionCookie)}`);
    assert(sessionCookie.secure === false, "development e2e session cookie unexpectedly uses the production Secure flag");
    const loginCookies = await loginContext.cookies(baseUrl);
    const previousCookieHeader = loginCookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
    const currentSession = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(currentSession?.session?.token, "successful login did not expose a server-confirmed session to the test");
    const signInEvents = await db.query(`SELECT COUNT(*)::int AS count FROM "AuthEvent" e JOIN "User" u ON u."id" = e."userId" WHERE u."email" = $1 AND e."type" = 'SIGNED_IN_EMAIL'`, [signupEmail]);
    assert(signInEvents.rows[0].count === 2, `expected verification and sign-in email events, got ${signInEvents.rows[0].count}`);

    const beforeRenewal = await db.query(`UPDATE "Session" SET "updatedAt" = (NOW() AT TIME ZONE 'UTC') - INTERVAL '2 days', "expiresAt" = (NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day' WHERE "id" = $1 RETURNING "expiresAt"`, [currentSession.session.id]);
    assert(beforeRenewal.rows.length === 1, "session row was not available for renewal check");
    const renewedSession = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(renewedSession?.user?.email === signupEmail, "session renewal removed a valid session");
    const afterRenewal = await db.query(`SELECT "expiresAt" FROM "Session" WHERE "id" = $1`, [currentSession.session.id]);
    assert(afterRenewal.rows.length === 1 && new Date(afterRenewal.rows[0].expiresAt).getTime() > Date.now() + 6 * 24 * 60 * 60 * 1000, "session get did not renew the expiry after updateAge");

    const profileUpdate = await page.evaluate(async () => fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed Auth E2E User" }),
    }).then(async (response) => ({ status: response.status, body: await response.json() })));
    assert(profileUpdate.status === 200 && profileUpdate.body?.profile?.name === "Renamed Auth E2E User", `own profile update failed: ${JSON.stringify(profileUpdate)}`);
    const userId = currentSession.user.id;
    const crossUserProfileUpdate = await page.evaluate(async (targetUserId) => fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: targetUserId, name: "Unauthorized change" }),
    }).then(async (response) => ({ status: response.status, body: await response.json() })), userId);
    assert(crossUserProfileUpdate.status === 400, `client-supplied user ID was accepted: ${JSON.stringify(crossUserProfileUpdate)}`);
    const storedProfile = await db.query(`SELECT "name" FROM "User" WHERE "id" = $1`, [userId]);
    assert(storedProfile.rows[0]?.name === "Renamed Auth E2E User", "cross-user profile attempt changed the authenticated user's profile");

    const expiredContext = await newBrowserContext();
    const expiredPage = await newPage(expiredContext);
    await clearLoginEmailLimit(signupEmail);
    await expiredPage.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await expiredPage.getByLabel("Email address").fill(signupEmail);
    await expiredPage.getByLabel("Password", { exact: true }).fill(signupPassword);
    await expiredPage.getByRole("button", { name: "Sign in" }).click();
    await expiredPage.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    const expiredSession = await expiredPage.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    const expiredAt = await db.query(`UPDATE "Session" SET "expiresAt" = (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 second' WHERE "token" = $1 RETURNING "id", TO_CHAR("expiresAt", 'YYYY-MM-DD HH24:MI:SS') AS "expiresAt"`, [expiredSession.session.token]);
    assert(expiredAt.rows.length === 1, "test could not expire the session row returned by Better Auth");
    const rejectedExpiredSession = await expiredPage.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    if (rejectedExpiredSession?.user) {
      const rowState = await db.query(`SELECT TO_CHAR("expiresAt", 'YYYY-MM-DD HH24:MI:SS') AS "expiresAt" FROM "Session" WHERE "token" = $1`, [expiredSession.session.token]);
      throw new Error(`expired session was accepted by Better Auth; stored expiry=${expiredAt.rows[0].expiresAt}; current row expiry=${rowState.rows[0]?.expiresAt ?? "deleted"}; response expiry=${rejectedExpiredSession.session?.expiresAt ?? "missing"}`);
    }
    await expiredPage.goto(`${baseUrl}/dashboard`, { waitUntil: "domcontentloaded" });
    const expiredProtectedApi = await expiredPage.evaluate(async () => fetch("/api/user/security/sessions").then((response) => response.status));
    assert(new URL(expiredPage.url()).pathname === "/sign-in" && expiredProtectedApi === 401, `expired session protection failed: page=${expiredPage.url()} api=${expiredProtectedApi}`);
    await expiredContext.close();

    await page.goto(`${baseUrl}/workspaces`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /account menu/ }).click();
    let workspaceLogoutRequests = 0;
    let releaseWorkspaceLogout;
    const workspaceLogoutGate = new Promise((resolve) => { releaseWorkspaceLogout = resolve; });
    await page.route(`${baseUrl}/api/auth/logout`, async (route) => {
      workspaceLogoutRequests += 1;
      await workspaceLogoutGate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: false }) });
    });
    const workspaceSignOut = page.getByRole("menuitem", { name: "Sign out" });
    const workspaceSignOutElement = await workspaceSignOut.elementHandle();
    const workspaceClick = workspaceSignOut.click();
    while (workspaceLogoutRequests === 0) await delay(10);
    await workspaceSignOutElement.evaluate((button) => button.click());
    releaseWorkspaceLogout();
    await workspaceClick;
    await page.getByRole("alert").filter({ hasText: "Sign out could not be confirmed" }).waitFor();
    assert(workspaceLogoutRequests === 1, `workspace menu submitted ${workspaceLogoutRequests} duplicate sign-out requests`);
    const sessionAfterWorkspaceLogoutFailure = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(sessionAfterWorkspaceLogoutFailure?.user?.email === signupEmail, "workspace sign-out failure falsely removed the active session");
    await page.unroute(`${baseUrl}/api/auth/logout`);

    await page.goto(`${baseUrl}/dashboard`, { waitUntil: "networkidle" });
    let dashboardLogoutRequests = 0;
    let releaseDashboardLogout;
    const dashboardLogoutGate = new Promise((resolve) => { releaseDashboardLogout = resolve; });
    await page.route(`${baseUrl}/api/auth/logout`, async (route) => {
      dashboardLogoutRequests += 1;
      await dashboardLogoutGate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: false }) });
    });
    await page.getByRole("banner").getByRole("button", { name: /profile menu/ }).click();
    const dashboardSignOut = page.getByRole("button", { name: "Sign out" });
    const dashboardSignOutElement = await dashboardSignOut.elementHandle();
    const dashboardClick = dashboardSignOut.click();
    while (dashboardLogoutRequests === 0) await delay(10);
    await dashboardSignOutElement.evaluate((button) => button.click());
    releaseDashboardLogout();
    await dashboardClick;
    await page.getByRole("alert").filter({ hasText: "Sign out could not be confirmed" }).waitFor();
    assert(dashboardLogoutRequests === 1, `dashboard sign-out submitted ${dashboardLogoutRequests} duplicate requests`);
    const sessionAfterLogoutFailure = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(sessionAfterLogoutFailure?.user?.email === signupEmail, "sign-out failure falsely removed the active session");
    await page.unroute(`${baseUrl}/api/auth/logout`);

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL((url) => url.pathname === "/sign-in", { timeout: 30_000 });
    const loggedOutSession = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(!loggedOutSession?.user, "successful logout left an authenticated browser session");
    const currentSessionRow = await db.query(`SELECT COUNT(*)::int AS count FROM "Session" WHERE token = $1`, [currentSession.session.token]);
    assert(currentSessionRow.rows[0].count === 0, "server-side session row remained after logout");
    const oldCookieSession = await fetch(`${baseUrl}/api/auth/get-session`, { headers: { cookie: previousCookieHeader } }).then((response) => response.json());
    assert(!oldCookieSession?.user, "the pre-logout cookie still authenticates after logout");
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.pathname === "/sign-in", { timeout: 15_000 });
    assert(!(await page.getByRole("heading", { name: /dashboard/i }).count()), "protected dashboard was rendered with an invalidated session");

    await page.goto(`${baseUrl}/sign-up?next=%2Fdashboard`);
    assert(new URL(page.url()).pathname === "/sign-up", "a logged-out user was treated as already signed in");
    for (const protectedPath of [
      "/dashboard",
      "/dashboard/repositories",
      "/dashboard/search",
      "/dashboard/architecture",
      "/dashboard/investigations",
      "/dashboard/evolution",
      "/dashboard/settings/profile",
      "/workspaces",
      "/repositories",
      "/investigations",
      "/settings",
    ]) {
      await page.goto(`${baseUrl}${protectedPath}`, { waitUntil: "domcontentloaded" });
      await page.waitForURL((url) => url.pathname === "/sign-in", { timeout: 15_000 });
      assert(new URL(page.url()).searchParams.get("next")?.startsWith(protectedPath), `protected route ${protectedPath} did not preserve a safe return path`);
    }
    const unauthenticatedAccountApi = await fetch(`${baseUrl}/api/user/security/sessions`);
    assert(unauthenticatedAccountApi.status === 401, `account API allowed unauthenticated access: ${unauthenticatedAccountApi.status}`);
    await loginContext.close();
  });

  await record("password reset is generic, changes credentials, revokes sessions, and records an event", async () => {
    const resetLogOffset = serverLog.length;
    const resetRequest = async (email, ip) => {
      const response = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": ip },
        body: JSON.stringify({ email, redirectTo: `${baseUrl}/reset-password` }),
      });
      return { status: response.status, body: await response.json().catch(() => ({})) };
    };
    const existingRequest = await resetRequest(signupEmail, "198.51.100.151");
    const unknownRequest = await resetRequest(`absent-reset-${process.pid}@example.test`, "198.51.100.152");
    assert(existingRequest.status === unknownRequest.status, "password reset exposed account existence through status");
    assert(JSON.stringify(existingRequest.body) === JSON.stringify(unknownRequest.body), "password reset exposed account existence through response body");

    const activeContext = await newBrowserContext();
    const activePage = await newPage(activeContext);
    await clearLoginEmailLimit(signupEmail);
    await activePage.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await activePage.getByLabel("Email address").fill(signupEmail);
    await activePage.getByLabel("Password", { exact: true }).fill(signupPassword);
    await activePage.getByRole("button", { name: "Sign in" }).click();
    await activePage.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });

    const resetContext = await newBrowserContext();
    const page = await newPage(resetContext);
    const resetMatch = await waitForLog(new RegExp(`Password reset for ${signupEmail.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}: (https?://\\S+)`), 15_000, resetLogOffset);
    const deliveredUrl = new URL(resetMatch[1]);
    assert(deliveredUrl.origin === baseUrl && deliveredUrl.pathname.startsWith("/api/auth/reset-password/"), `unexpected reset URL ${deliveredUrl}`);
    const token = deliveredUrl.pathname.split("/").at(-1);
    assert(token, "password reset email did not contain a token");
    const hashedIdentifier = createHash("sha256").update(`reset-password:${token}`).digest("base64url");
    const tokenStorage = await db.query(`SELECT "identifier" FROM "Verification" WHERE "identifier" = $1`, [hashedIdentifier]);
    assert(tokenStorage.rows.length === 1, "reset token identifier was not stored as a hash");
    const rawTokenStorage = await db.query(`SELECT COUNT(*)::int AS count FROM "Verification" WHERE "identifier" = $1`, [`reset-password:${token}`]);
    assert(rawTokenStorage.rows[0].count === 0, "raw reset token identifier was stored");

    const invalidTokenResponse = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.153" },
      body: JSON.stringify({ token: "invalid-token", newPassword: "ChangedSecurePass8" }),
    });
    assert(invalidTokenResponse.status === 400, `invalid reset token returned ${invalidTokenResponse.status}`);
    const weakPasswordResponse = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.154" },
      body: JSON.stringify({ token, newPassword: "lowercase8" }),
    });
    const weakPasswordBody = await weakPasswordResponse.json().catch(() => ({}));
    assert(weakPasswordResponse.status === 400, `weak reset password returned ${weakPasswordResponse.status}`);
    assert(String(weakPasswordBody.message ?? weakPasswordBody.error ?? "").toLowerCase().includes("uppercase"), "reset endpoint did not explain the server-side password rule safely");

    await page.goto(deliveredUrl.toString(), { waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.pathname === "/reset-password", { timeout: 15_000 });
    assert(Boolean(new URL(page.url()).searchParams.get("token")), "reset callback did not include the one-time token");
    await page.getByRole("textbox", { name: "New password", exact: true }).fill("ChangedSecurePass8");
    await page.getByRole("textbox", { name: "Confirm new password", exact: true }).fill("ChangedSecurePass8");
    await page.getByRole("button", { name: "Reset password" }).click();
    await page.getByRole("heading", { name: "Password updated" }).waitFor();
    const user = await db.query(`SELECT "id" FROM "User" WHERE "email" = $1`, [signupEmail]);
    assert(user.rows.length === 1, "reset user was not found");
    const sessions = await db.query(`SELECT COUNT(*)::int AS count FROM "Session" WHERE "userId" = $1`, [user.rows[0].id]);
    assert(sessions.rows[0].count === 0, `reset did not revoke existing sessions (${sessions.rows[0].count} remain)`);
    const oldContextSession = await activePage.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(!oldContextSession?.user, "password reset left an authenticated session active");
    const events = await db.query(`SELECT COUNT(*)::int AS count FROM "AuthEvent" WHERE "userId" = $1 AND type = 'PASSWORD_CHANGED'`, [user.rows[0].id]);
    assert(events.rows[0].count === 1, `expected one password-changed event, got ${events.rows[0].count}`);
    await resetContext.close();
    await activeContext.close();
  });

  await record("expired password reset tokens are rejected", async () => {
    const email = signupEmail;
    const resetLogOffset = serverLog.length;
    const response = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.155" },
      body: JSON.stringify({ email, redirectTo: `${baseUrl}/reset-password` }),
    });
    assert(response.ok, `reset request failed with ${response.status}`);
    const escaped = email.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&");
    const match = await waitForLog(new RegExp(`Password reset for ${escaped}: (https?://\\S+)`), 15_000, resetLogOffset);
    const token = new URL(match[1]).pathname.split("/").at(-1);
    assert(token, "reset token is missing");
    const identifier = createHash("sha256").update(`reset-password:${token}`).digest("base64url");
    const expired = await db.query(`UPDATE "Verification" SET "expiresAt" = TIMESTAMP '2000-01-01 00:00:00' WHERE "identifier" = $1 RETURNING "id", "expiresAt"`, [identifier]);
    assert(expired.rows.length === 1 && new Date(expired.rows[0].expiresAt).getTime() < Date.now(), "E2E did not expire the actual reset token row");
    const persistedExpiry = await db.query(`SELECT "id", TO_CHAR("expiresAt", 'YYYY-MM-DD HH24:MI:SS') AS "expiresAt" FROM "Verification" WHERE "identifier" = $1`, [identifier]);
    assert(persistedExpiry.rows.length === 1 && String(persistedExpiry.rows[0].expiresAt).startsWith("2000-01-01"), `expired reset timestamp did not persist to the verification row: ${JSON.stringify(persistedExpiry.rows)}`);
    const reset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.156" },
      body: JSON.stringify({ token, newPassword: "ChangedSecurePass8" }),
    });
    const resetBody = await reset.json().catch(() => ({}));
    if (reset.status !== 400) {
      const remaining = await db.query(`SELECT "expiresAt" FROM "Verification" WHERE "identifier" = $1`, [identifier]);
      throw new Error(`expired reset token returned ${reset.status} ${JSON.stringify(resetBody)}; persisted expiry=${String(persistedExpiry.rows[0]?.expiresAt)}; row remaining=${remaining.rows.length}`);
    }
  });

  await record("a reset token can be consumed only once under concurrent submission", async () => {
    const resetLogOffset = serverLog.length;
    const response = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.157" },
      body: JSON.stringify({ email: signupEmail, redirectTo: `${baseUrl}/reset-password` }),
    });
    assert(response.ok, `reset request failed with ${response.status}`);
    const escaped = signupEmail.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&");
    const match = await waitForLog(new RegExp(`Password reset for ${escaped}: (https?://\\S+)`), 15_000, resetLogOffset);
    const token = new URL(match[1]).pathname.split("/").at(-1);
    assert(token, "reset token is missing");
    const submit = () => fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-forwarded-for": "198.51.100.158" },
      body: JSON.stringify({ token, newPassword: "ChangedSecurePass8" }),
    }).then(async (result) => ({ status: result.status, body: await result.json().catch(() => ({})) }));
    const results = await Promise.all([submit(), submit()]);
    assert(results.filter((result) => result.status >= 200 && result.status < 300).length === 1, `expected one reset success: ${JSON.stringify(results)}`);
    const loser = results.find((result) => result.status < 200 || result.status >= 300);
    assert(loser?.status === 400, `unexpected concurrent reset loser: ${JSON.stringify(loser)}`);
    assert(!JSON.stringify(loser.body).match(/prisma|database|P20\d\d/i), "concurrent reset exposed a database error");
  });

  await record("password reset rejects the old password and accepts the new password", async () => {
    const loginContext = await newBrowserContext();
    const page = await newPage(loginContext);
    await clearLoginEmailLimit(signupEmail);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill(signupPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.locator(".auth-error-banner").filter({ hasText: "Incorrect email or password." }).waitFor();
    await page.getByLabel("Password", { exact: true }).fill("ChangedSecurePass8");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    await loginContext.close();
  });

  await record("auth completion preserves safe paths and blocks malicious redirects", async () => {
    await clearLoginEmailLimit(signupEmail);
    const completionContext = await newBrowserContext();
    const completionPage = await newPage(completionContext);
    await completionPage.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await completionPage.getByLabel("Email address").fill(signupEmail);
    await completionPage.getByLabel("Password", { exact: true }).fill("ChangedSecurePass8");
    await completionPage.getByRole("button", { name: "Sign in" }).click();
    await completionPage.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    await completionPage.goto(`${baseUrl}/auth/complete?next=%2Fdashboard%2Fsearch`, { waitUntil: "domcontentloaded" });
    assert(new URL(completionPage.url()).origin === baseUrl, "safe completion left the app origin");
    assert(new URL(completionPage.url()).pathname === "/dashboard/search", `safe next ended at ${completionPage.url()}`);
    await completionPage.goto(`${baseUrl}/auth/complete?next=https%3A%2F%2Fevil.example`, { waitUntil: "domcontentloaded" });
    assert(new URL(completionPage.url()).origin === baseUrl, "malicious completion left the app origin");
    assert(new URL(completionPage.url()).pathname === "/dashboard", `malicious next did not use dashboard fallback: ${completionPage.url()}`);
    await completionContext.close();
  });

  await record("GitHub denied and missing-email outcomes return safe messages", async () => {
    const providerContext = await newBrowserContext();
    const page = await newPage(providerContext);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    const socialResponse = async (message) => page.route("**/api/auth/sign-in/social", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ url: `${baseUrl}/sign-in?error=${encodeURIComponent(message)}`, redirect: true }),
    }));
    await socialResponse("access_denied");
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    const banner = page.locator(".auth-error-banner");
    await banner.filter({ hasText: "cancelled" }).waitFor();
    const deniedMessage = await banner.innerText();
    assert(deniedMessage.includes("cancelled"), `denied GitHub consent message missing: ${JSON.stringify(deniedMessage)}`);
    await page.goto(`${baseUrl}/sign-in?error=email_not_found`, { waitUntil: "networkidle" });
    const emailLessBanner = page.locator(".auth-error-banner");
    await emailLessBanner.filter({ hasText: "did not return a verified email" }).waitFor();
    const missingEmailMessage = await emailLessBanner.innerText();
    assert(missingEmailMessage.includes("did not return a verified email"), `missing GitHub email message missing: ${JSON.stringify(missingEmailMessage)}`);
    await providerContext.close();
  });

  await record("pending invitation pre-fills and locks the invited email", async () => {
    const token = `invite-${process.pid}-${"a".repeat(32)}`;
    const email = `invited-${process.pid}@example.test`;
    const workspaceId = await seedInvitation(token, email);
    const invitationContext = await newBrowserContext();
    const page = await newPage(invitationContext);
    await page.goto(`${baseUrl}/sign-up?next=${encodeURIComponent(`/invite/${token}`)}`, { waitUntil: "networkidle" });
    const emailInput = page.getByLabel("Work email");
    assert(await emailInput.inputValue() === email, "invitation email was not prefilled");
    assert(await emailInput.isDisabled() === false && await emailInput.getAttribute("readonly") !== null, "invitation email was not read-only");
    await invitationContext.close();
    await db.query(`DELETE FROM "Workspace" WHERE "id" = $1`, [workspaceId]);
  });

  await record("account password and email changes are verified, and account deletion preserves workspace investigations", async () => {
    const accountContext = await newBrowserContext();
    const page = await newPage(accountContext);
    await clearLoginEmailLimit(signupEmail);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill("ChangedSecurePass8");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });

    const weakPassword = await page.evaluate(async () => fetch("/api/user/security/password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "ChangedSecurePass8", newPassword: "weak" }),
    }).then((response) => response.status));
    assert(weakPassword === 400, `weak account password change returned ${weakPassword}`);
    const wrongCurrentPassword = await page.evaluate(async () => fetch("/api/user/security/password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "WrongCurrentPass8", newPassword: "FinalSecurePass9" }),
    }).then((response) => response.status));
    assert(wrongCurrentPassword === 400, `incorrect current password returned ${wrongCurrentPassword}`);
    const passwordChange = await page.evaluate(async () => fetch("/api/user/security/password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "ChangedSecurePass8", newPassword: "FinalSecurePass9" }),
    }).then(async (response) => ({ status: response.status, body: await response.json() })));
    assert(passwordChange.status === 200 && passwordChange.body?.status === true, `valid password change failed: ${JSON.stringify(passwordChange)}`);
    const stillSignedIn = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    assert(stillSignedIn?.user?.email === signupEmail, "successful password change did not preserve the current session");

    const owner = await db.query(`SELECT u."id", wm."workspaceId" FROM "User" u JOIN "WorkspaceMember" wm ON wm."userId" = u."id" WHERE u."email" = $1 ORDER BY wm."createdAt" LIMIT 1`, [signupEmail]);
    assert(owner.rows.length === 1, "account user/workspace membership was not found");
    const ownerDeleteBlocked = await page.evaluate(async () => fetch("/api/user/account", {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation: "DELETE", password: "FinalSecurePass9" }),
    }).then(async (response) => ({ status: response.status, body: await response.json() })));
    assert(ownerDeleteBlocked.status === 409, `workspace owner account deletion was not blocked: ${JSON.stringify(ownerDeleteBlocked)}`);

    await page.goto(`${baseUrl}/dashboard/settings/profile`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Change email" }).click();
    const newEmail = `changed-${process.pid}@example.test`;
    const emailLogOffset = serverLog.length;
    await page.getByLabel("New email address").fill(newEmail);
    await page.getByRole("button", { name: "Send verification code" }).click();
    const escapedEmail = newEmail.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&");
    const emailCodeLog = await waitForLog(new RegExp(`Email-change code to ${escapedEmail}: (\\d{6})`), 15_000, emailLogOffset);
    await page.getByLabel("Six-digit verification code").fill(emailCodeLog[1]);
    await page.getByRole("button", { name: "Verify and change email" }).click();
    await page.getByRole("status").filter({ hasText: "Email address updated." }).waitFor({ state: "visible", timeout: 15_000 });
    await page.getByText(newEmail, { exact: true }).waitFor({ state: "visible", timeout: 15_000 });
    await page.reload({ waitUntil: "networkidle" });
    const changedUser = await db.query(`SELECT "id", "email", "emailVerified" FROM "User" WHERE "id" = $1`, [owner.rows[0].id]);
    assert(changedUser.rows[0]?.email === newEmail && changedUser.rows[0]?.emailVerified === true, "email change did not verify and persist the new address");
    const changedSession = await page.evaluate(async () => (await fetch("/api/auth/get-session")).json());
    await page.getByRole("heading", { name: "Profile & Preferences" }).waitFor({ state: "visible", timeout: 15_000 });
    try {
      await page.getByText(newEmail, { exact: true }).waitFor({ state: "visible", timeout: 15_000 });
    } catch {
      const pageState = await page.evaluate(() => ({ url: location.href, title: document.title, bodyText: document.body.innerText, headings: Array.from(document.querySelectorAll("h1,h2"), (heading) => heading.textContent) }));
      throw new Error(`verified email is not visible in the refreshed profile; session=${changedSession?.user?.email ?? "none"}; page=${JSON.stringify(pageState).slice(0, 1_500)}`);
    }
    const profileText = await page.locator("body").innerText();
    assert(changedSession?.user?.email === newEmail && profileText.includes(newEmail), `email change did not refresh the visible profile and session; session=${changedSession?.user?.email ?? "none"}; profile text=${profileText.slice(0, 1_500)}`);

    const backupOwnerId = `user_auth_backup_owner_${process.pid}`;
    const backupMemberId = `member_auth_backup_owner_${process.pid}`;
    await db.query(`INSERT INTO "User" ("id", "email", "emailVerified", "name", "createdAt", "updatedAt") VALUES ($1, $2, true, 'Backup Owner', NOW(), NOW())`, [backupOwnerId, `backup-owner-${process.pid}@example.test`]);
    await db.query(`INSERT INTO "WorkspaceMember" ("id", "workspaceId", "userId", "role", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'OWNER', NOW(), NOW())`, [backupMemberId, owner.rows[0].workspaceId, backupOwnerId]);
    await db.query(`UPDATE "WorkspaceMember" SET "role" = 'MEMBER' WHERE "workspaceId" = $1 AND "userId" = $2`, [owner.rows[0].workspaceId, owner.rows[0].id]);
    const repositoryId = `repo_auth_delete_${process.pid}`;
    await db.query(`INSERT INTO "Repository" ("id", "workspaceId", "owner", "name", "fullName", "createdAt", "updatedAt") VALUES ($1, $2, 'acme', $3, $4, NOW(), NOW())`, [repositoryId, owner.rows[0].workspaceId, `auth-delete-${process.pid}`, `acme/auth-delete-${process.pid}`]);
    const investigationId = `investigation_auth_delete_${process.pid}`;
    await db.query(`INSERT INTO "Investigation" ("id", "workspaceId", "repositoryId", "createdById", "title", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, 'Investigation survives account deletion', NOW(), NOW())`, [investigationId, owner.rows[0].workspaceId, repositoryId, owner.rows[0].id]);
    const stepId = `step_auth_delete_${process.pid}`;
    await db.query(`INSERT INTO "InvestigationStep" ("id", "investigationId", "phase", "order", "heading", "description", "citationIndices") VALUES ($1, $2, 'analysis', 0, 'Retained step', 'Account removal must not erase workspace history.', ARRAY[]::integer[])`, [stepId, investigationId]);

    const deletion = await page.evaluate(async () => fetch("/api/user/account", {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation: "DELETE", password: "FinalSecurePass9" }),
    }).then(async (response) => ({ status: response.status, body: await response.json() })));
    assert(deletion.status === 200 && deletion.body?.success === true, `confirmed account deletion failed: ${JSON.stringify(deletion)}`);
    const deletedUser = await db.query(`SELECT COUNT(*)::int AS count FROM "User" WHERE "id" = $1`, [owner.rows[0].id]);
    const deletedAuthData = await db.query(`SELECT (SELECT COUNT(*) FROM "Session" WHERE "userId" = $1)::int AS sessions, (SELECT COUNT(*) FROM "Account" WHERE "userId" = $1)::int AS accounts, (SELECT COUNT(*) FROM "AuthEvent" WHERE "userId" = $1)::int AS events, (SELECT COUNT(*) FROM "WorkspaceMember" WHERE "userId" = $1)::int AS memberships`, [owner.rows[0].id]);
    const retainedInvestigation = await db.query(`SELECT "createdById" FROM "Investigation" WHERE "id" = $1`, [investigationId]);
    const retainedStep = await db.query(`SELECT COUNT(*)::int AS count FROM "InvestigationStep" WHERE "id" = $1`, [stepId]);
    assert(deletedUser.rows[0].count === 0, "account user remained after successful deletion");
    assert(Object.values(deletedAuthData.rows[0]).every((count) => count === 0), `account-scoped credentials or memberships remained: ${JSON.stringify(deletedAuthData.rows[0])}`);
    assert(retainedInvestigation.rows.length === 1 && retainedInvestigation.rows[0].createdById === null, "workspace investigation was not retained with anonymous former-member attribution");
    assert(retainedStep.rows[0].count === 1, "workspace investigation steps were deleted with the account");
    await accountContext.close();
  });

  await record("profile settings render for a verified account without a workspace", async () => {
    const noWorkspaceEmail = `no-workspace-${process.pid}@example.test`;
    const noWorkspaceContext = await newBrowserContext();
    const page = await newPage(noWorkspaceContext);
    await page.goto(`${baseUrl}/sign-up`, { waitUntil: "networkidle" });
    const verificationLogOffset = serverLog.length;
    await fillSignUp(page, { name: "No Workspace User", email: noWorkspaceEmail, password: "NoWorkspacePass8" });
    const createAccountButton = page.getByRole("button", { name: "Create account" });
    if (await createAccountButton.isDisabled()) {
      throw new Error(`no-workspace signup button was disabled: ${await page.locator("body").innerText()}`);
    }
    await createAccountButton.click({ timeout: 5_000 });
    await page.waitForURL((url) => url.pathname === "/verify-email", { timeout: 30_000 });
    const escaped = noWorkspaceEmail.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&");
    const verification = await waitForLog(new RegExp(`Verification code to ${escaped}: (\\d{6})`), 15_000, verificationLogOffset);
    for (const [index, digit] of verification[1].split("").entries()) await page.getByLabel(`Verification code digit ${index + 1}`).fill(digit);
    await page.getByRole("button", { name: "Verify email" }).click();
    await page.waitForURL((url) => url.pathname === "/auth/welcome", { timeout: 30_000 });
    await page.goto(`${baseUrl}/dashboard/settings/profile`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Profile & Preferences" }).waitFor();
    assert(await page.getByRole("heading", { name: "Danger zone" }).count() === 1, "account settings did not load for a user without a workspace");
    await noWorkspaceContext.close();
  });

  await record("no uncaught browser errors during auth e2e", async () => {
    assert(browserErrors.length === 0, browserErrors.join("\n") || "browser errors found");
  });
}

try {
  await main();
} catch (error) {
  runtimeErrors.push(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await browser?.close().catch(() => undefined);
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await exited;
  }
  await db.end().catch(() => undefined);
  await rm(tempRoot, { recursive: true, force: true });
}

if (runtimeErrors.length) console.error(runtimeErrors.join("\n"));
const passed = results.filter((result) => result.passed).length;
const failed = results.length - passed + runtimeErrors.length;
console.log(`Auth e2e: ${passed} passed, ${failed} failed.`);
if (failed && serverLog) console.error(`Next.js e2e server log (tail):\n${serverLog.slice(-12_000)}`);
if (failed) process.exitCode = 1;
