import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://localhost:3010";
const output = path.join(process.cwd(), "artifacts", "evolution");
const tempOutput = process.env.EVO_TEMP_DIR ?? "/tmp/rt-evolution-verification";
const password = "verify-this-password-2026";
const results = [];
await mkdir(output, { recursive: true });

async function signup(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${baseUrl}/sign-up`, { waitUntil: "domcontentloaded" });
  await page.locator("#sign-up-email").first().waitFor({ state: "visible", timeout: 15000 });
  await page.locator("#sign-up-name").first().fill("Evolution Smoke Verification");
  await page.locator("#sign-up-email").first().fill(`evolution-smoke-${Date.now()}@example.test`);
  const email = await page.locator("#sign-up-email").first().inputValue();
  await page.locator("#sign-up-password").first().fill(password);
  await page.locator("#sign-up-confirm-password").first().fill(password);
  await page.getByRole("button", { name: "Create account" }).first().click();
  await page.waitForFunction(() => window.location.pathname.startsWith("/dashboard"), null, { timeout: 20000 });
  return { context, email };
}

async function seed(email) {
  const result = await new Promise((resolve, reject) => {
    const child = spawn("node_modules/.bin/tsx", ["scripts/evolution-seed.ts"], {
      env: { ...process.env, E2E_USER_EMAIL: email },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => stdout += chunk);
    child.stderr.on("data", (chunk) => stderr += chunk);
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || `seed exited ${code}`)));
  });
  return JSON.parse(result.trim().split("\n").at(-1));
}

async function checkRoute(browser, storageState, name, route) {
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
  page.on("pageerror", (error) => errors.push(`exception: ${error.message}`));
  let error = null;
  try {
    const response = await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle", timeout: 30000 });
    assert(response && response.status() < 400, `HTTP ${response?.status() ?? "no response"}`);
    await page.locator("body").waitFor();
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    await page.screenshot({ path: path.join(output, `smoke-${name}.png`), fullPage: false });
    await page.waitForTimeout(100);
    assert.deepEqual(errors, [], errors.join("\n"));
  } catch (caught) {
    error = caught;
  } finally {
    await context.close().catch(() => {});
  }
  const row = { name, ok: !error, ...(error ? { error: error.stack ?? String(error) } : {}) };
  results.push(row);
  console.log(`${row.ok ? "PASS" : "FAIL"} smoke: ${name}${error ? ` — ${error.message ?? error}` : ""}`);
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
let context;
try {
  const account = await signup(browser);
  context = account.context;
  const fixture = await seed(account.email);
  const storageState = await context.storageState();
  await mkdir(tempOutput, { recursive: true });
  await context.storageState({ path: path.join(tempOutput, "user-a-storage.json") });

  const routes = [
    ["dashboard", "/dashboard"],
    ["repositories", "/dashboard/repositories"],
    ["code-search", "/dashboard/search"],
    ["architecture", `/dashboard/architecture?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}`],
    ["architecture-compare", `/dashboard/architecture?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}&base=${fixture.changedSha}&head=${fixture.headSha}`],
    ["investigations", `/dashboard/investigations?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}`],
    ["evolution", `/dashboard/evolution?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}`],
    ["evolution-preview", "/dashboard/evolution/preview"],
  ];
  for (const [name, route] of routes) await checkRoute(browser, storageState, name, route);
} finally {
  await context?.close();
  await browser.close();
}

const summary = { passed: results.filter((row) => row.ok).length, failed: results.filter((row) => !row.ok).length };
await writeFile(path.join(output, "smoke-results.json"), JSON.stringify({ summary, results }, null, 2));
console.log(`RESULT ${JSON.stringify(summary)}`);
if (summary.failed > 0) process.exitCode = 1;
