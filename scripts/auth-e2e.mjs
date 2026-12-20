import { createHash } from "node:crypto";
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
const databaseUrl = "postgresql://codexscratch@127.0.0.1:6543/repotapestry_auth_scratch";
const secret = "auth-e2e-only-secret-that-is-long-enough-to-pass-validation";
const results = [];
const runtimeErrors = [];
let server;
let serverLog = "";
let browser;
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
      if (response.status === 200 || response.status === 307 || response.status === 308) return;
    } catch {}
    await delay(500);
  }
  throw new Error(`Next.js e2e server did not become ready within 120 seconds.\n${serverLog}`);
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
      if (/Failed to load resource: the server responded with a status of (401|422|429)/.test(text)) return;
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

  const context = await browser.newContext();
  const signupPage = await newPage(context);
  await record("keyboard-only signup creates a session and reaches the no-workspace dashboard", async () => {
    await signupPage.goto(`${baseUrl}/sign-up`, { waitUntil: "networkidle" });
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
    await signupPage.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    await signupPage.locator(".dashboard-page").waitFor({ state: "visible", timeout: 20_000 });
    const dashboardText = await signupPage.locator("body").innerText();
    assert(await signupPage.getByText(/Connect a repository from Workspaces/).count() === 1, `workspace-free dashboard composer state did not render: ${dashboardText.slice(0, 1200)}`);
    assert(await signupPage.getByText(/No workspaces yet\./).count() === 1, "the dashboard did not confirm that the new account has no workspace");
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
    assert(user.rows.length === 1 && user.rows[0].emailVerified === false, "signup unexpectedly verified the email");
  });

  await record("signup client rejects a weak password and a mismatch", async () => {
    const validationContext = await browser.newContext();
    const page = await newPage(validationContext);
    await page.goto(`${baseUrl}/sign-up`, { waitUntil: "networkidle" });
    await fillSignUp(page, { name: "Validation User", email: `validation-${process.pid}@example.test`, password: "weak", confirmPassword: "different" });
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByText("Use at least 8 characters.", { exact: true }).waitFor();
    await page.getByText("Passwords do not match.", { exact: true }).waitFor();
    await validationContext.close();
  });

  await record("duplicate email displays the approved sign-in message", async () => {
    const duplicateContext = await browser.newContext();
    const page = await newPage(duplicateContext);
    await page.goto(`${baseUrl}/sign-up`, { waitUntil: "networkidle" });
    await fillSignUp(page, { name: "Duplicate User", email: signupEmail.toUpperCase(), password: signupPassword });
    await page.getByRole("button", { name: "Create account" }).click();
    const banner = page.locator(".auth-error-banner");
    await banner.filter({ hasText: "An account with this email already exists. Sign in instead." }).waitFor();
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

  await record("unknown and incorrect sign-in credentials share one message", async () => {
    const loginContext = await browser.newContext();
    const page = await newPage(loginContext);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(`absent-${process.pid}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("IncorrectPass7");
    await page.getByRole("button", { name: "Sign in" }).click();
    const banner = page.locator(".auth-error-banner");
    await banner.filter({ hasText: "Incorrect email or password." }).waitFor();
    const absentMessage = await banner.innerText();
    await page.getByLabel("Email address").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill("IncorrectPass7");
    await page.getByRole("button", { name: "Sign in" }).click();
    await banner.filter({ hasText: absentMessage }).waitFor();
    assert(absentMessage === "Incorrect email or password.", `unknown account message was ${JSON.stringify(absentMessage)}`);
    assert(await banner.innerText() === absentMessage, "existing account failure differed from unknown account failure");
    await loginContext.close();
  });

  await record("valid email sign-in works and already-signed-in pages redirect", async () => {
    const loginContext = await browser.newContext();
    const page = await newPage(loginContext);
    await page.goto(`${baseUrl}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill(signupPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    const signInEvents = await db.query(`SELECT COUNT(*)::int AS count FROM "AuthEvent" e JOIN "User" u ON u."id" = e."userId" WHERE u."email" = $1 AND e."type" = 'SIGNED_IN_EMAIL'`, [signupEmail]);
    assert(signInEvents.rows[0].count === 2, `expected signup and sign-in email events, got ${signInEvents.rows[0].count}`);
    await page.goto(`${baseUrl}/sign-up?next=%2Fdashboard`);
    await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    await loginContext.close();
  });

  await record("auth completion preserves safe paths and blocks malicious redirects", async () => {
    await signupPage.goto(`${baseUrl}/auth/complete?next=%2Fdashboard%2Fsearch`, { waitUntil: "domcontentloaded" });
    assert(new URL(signupPage.url()).origin === baseUrl, "safe completion left the app origin");
    assert(new URL(signupPage.url()).pathname === "/dashboard/search", `safe next ended at ${signupPage.url()}`);
    await signupPage.goto(`${baseUrl}/auth/complete?next=https%3A%2F%2Fevil.example`, { waitUntil: "domcontentloaded" });
    assert(new URL(signupPage.url()).origin === baseUrl, "malicious completion left the app origin");
    assert(new URL(signupPage.url()).pathname === "/dashboard", `malicious next did not use dashboard fallback: ${signupPage.url()}`);
  });

  await record("GitHub denied and missing-email outcomes return safe messages", async () => {
    const providerContext = await browser.newContext();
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
    const invitationContext = await browser.newContext();
    const page = await newPage(invitationContext);
    await page.goto(`${baseUrl}/sign-up?next=${encodeURIComponent(`/invite/${token}`)}`, { waitUntil: "networkidle" });
    const emailInput = page.getByLabel("Work email");
    assert(await emailInput.inputValue() === email, "invitation email was not prefilled");
    assert(await emailInput.isDisabled() === false && await emailInput.getAttribute("readonly") !== null, "invitation email was not read-only");
    await invitationContext.close();
    await db.query(`DELETE FROM "Workspace" WHERE "id" = $1`, [workspaceId]);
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
