import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://localhost:3010";
const output = path.join(process.cwd(), "artifacts", "evolution");
const password = "verify-this-password-2026";
const run = [];
await mkdir(output, { recursive: true });

function report(name, error) {
  const row = { name, ok: !error, ...(error ? { error: error?.stack ?? String(error) } : {}) };
  run.push(row);
  console.log(`${row.ok ? "PASS" : "FAIL"} e2e: ${name}${error ? ` — ${error.message ?? error}` : ""}`);
}

async function signup(browser, label) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${baseUrl}/sign-up`, { waitUntil: "domcontentloaded" });
  await page.locator("#sign-up-email").first().waitFor({ state: "visible", timeout: 15000 });
  await page.locator("#sign-up-name").first().fill(`${label} Verification`);
  await page.locator("#sign-up-email").first().fill(`${label.toLowerCase()}-${Date.now()}@example.test`);
  const email = await page.locator("#sign-up-email").first().inputValue();
  await page.locator("#sign-up-password").first().fill(password);
  await page.locator("#sign-up-confirm-password").first().fill(password);
  await page.getByRole("button", { name: "Create account" }).first().click();
  await page.waitForFunction(() => window.location.pathname.startsWith("/dashboard"), null, { timeout: 20000 });
  await page.waitForLoadState("domcontentloaded");
  return { context, page, email };
}

async function signin(browser, label, email) {
  if (!email) return signup(browser, label);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${baseUrl}/sign-in`, { waitUntil: "domcontentloaded" });
  await page.locator("#sign-in-email").first().waitFor({ state: "visible", timeout: 15000 });
  await page.locator("#sign-in-email").first().fill(email);
  await page.locator("#sign-in-password").first().fill(password);
  await page.getByRole("button", { name: "Sign in" }).first().click();
  await page.waitForFunction(() => window.location.pathname.startsWith("/dashboard"), null, { timeout: 20000 });
  return { context, page, email };
}

async function seed(email) {
  const env = { ...process.env, E2E_USER_EMAIL: email };
  const result = await new Promise((resolve, reject) => {
    const child = spawn("node_modules/.bin/tsx", ["scripts/evolution-seed.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => stdout += chunk);
    child.stderr.on("data", (chunk) => stderr += chunk);
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr || `seed exited ${code}`)));
  });
  const line = result.stdout.trim().split("\n").at(-1);
  return JSON.parse(line);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
let accountA;
let accountB;
let fixture;
try {
  accountA = await signin(browser, "evolution-a", process.env.E2E_USER_EMAIL);
  fixture = await seed(accountA.email);
  accountB = await signin(browser, "evolution-b", process.env.E2E_USER_B_EMAIL);
  const aPage = accountA.page;
  const bPage = accountB.page;

  const evolutionUrl = `${baseUrl}/dashboard/evolution?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}&range=30d`;
  async function e2e(name, callback) {
    let error = null;
    try { await callback(); } catch (caught) { error = caught; }
    report(name, error);
  }

  await e2e("timeline selection writes commit to URL", async () => {
    await aPage.goto(evolutionUrl, { waitUntil: "networkidle" });
    await aPage.getByRole("button", { name: /Require HMAC timestamp tolerance window/ }).click();
    await aPage.waitForURL((url) => url.searchParams.get("commit") === fixture.changedSha);
    assert.equal(new URL(aPage.url()).searchParams.get("commit"), fixture.changedSha);
  });

  await e2e("time-range and module filters update URL state", async () => {
    await aPage.goto(evolutionUrl.replace("range=30d", "range=14d"), { waitUntil: "networkidle" });
    await aPage.getByRole("button", { name: "30 days" }).click();
    await aPage.waitForURL((url) => url.searchParams.get("range") === "30d");
    await aPage.getByRole("group", { name: "Filter by module" }).getByRole("button", { name: "billing-engine", exact: true }).click();
    await aPage.waitForURL((url) => url.searchParams.get("module") === "billing-engine");
    assert.equal(new URL(aPage.url()).searchParams.get("range"), "30d");
  });

  await e2e("Load older appends the next page", async () => {
    await aPage.goto(evolutionUrl, { waitUntil: "networkidle" });
    await aPage.getByText("Showing 20 of 22 commits").waitFor();
    await aPage.getByRole("button", { name: "Load older" }).click();
    await aPage.getByText("Showing 22 of 22 commits").waitFor({ timeout: 15000 });
  });

  await e2e("all three investigation impact statuses are shown precisely", async () => {
    await aPage.goto(`${evolutionUrl}&commit=${fixture.changedSha}`, { waitUntil: "networkidle" });
    await aPage.getByText("Evidence changed", { exact: true }).waitFor();
    assert(await aPage.getByText("May be affected", { exact: true }).count() >= 1);
    await aPage.getByText("Cited code unchanged", { exact: true }).waitFor();
    await aPage.getByText(/Impact checks compare cited source ranges and module attribution/).waitFor();
  });

  await e2e("Compare revisions picker opens and creates architecture deep link", async () => {
    await aPage.goto(evolutionUrl, { waitUntil: "networkidle" });
    await aPage.getByRole("button", { name: "Compare revisions" }).click();
    await aPage.getByRole("dialog", { name: "Compare revisions" }).waitFor();
    const selects = aPage.getByRole("dialog").locator("select");
    await selects.nth(0).selectOption(fixture.changedSha);
    await selects.nth(1).selectOption(fixture.headSha);
    await aPage.getByRole("button", { name: "Open comparison" }).click();
    await aPage.waitForURL((url) => url.pathname === "/dashboard/architecture" && url.searchParams.get("base") === fixture.changedSha && url.searchParams.get("head") === fixture.headSha);
    await aPage.getByText("Compare indexed revisions").waitFor();
  });

  await e2e("Investigate this change opens a stub-provider investigation", async () => {
    await aPage.goto(`${baseUrl}/dashboard/evolution?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}&commit=${fixture.headSha}`, { waitUntil: "networkidle" });
    const investigate = aPage.getByRole("button", { name: "Investigate this change" });
    await assert.doesNotReject(async () => assert.equal(await investigate.isDisabled(), false));
    await investigate.click();
    await aPage.waitForURL((url) => /^\/dashboard\/investigations\//.test(url.pathname), { timeout: 30000 });
  });

  await e2e("direct commit deep link restores selected commit", async () => {
    await aPage.goto(`${evolutionUrl}&commit=${fixture.changedSha}`, { waitUntil: "networkidle" });
    assert.equal(new URL(aPage.url()).searchParams.get("commit"), fixture.changedSha);
    await aPage.getByRole("heading", { name: /Require HMAC timestamp tolerance window/ }).waitFor();
  });

  await e2e("commit message and author are rendered as text, not executable markup", async () => {
    await aPage.goto(`${baseUrl}/dashboard/evolution?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}&range=30d`, { waitUntil: "networkidle" });
    await aPage.getByText("<img src=x onerror=alert(1)> unsafe test commit", { exact: true }).waitFor();
    assert((await aPage.locator("body").innerText()).includes("<img src=x onerror=alert(1)>"));
    assert.equal(await aPage.locator("img[src='x']").count(), 0);
    assert.equal(await aPage.locator("[onerror]").count(), 0);
  });

  await e2e("user B cannot read A's Evolution or Architecture data", async () => {
    const paths = [
      ["GET", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution`],
      ["GET", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution/commits/${fixture.changedSha}`],
      ["GET", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution/commits/${fixture.changedSha}/diff`],
      ["GET", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution/search?q=webhook`],
      ["GET", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution/${fixture.changedSha}`],
      ["POST", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution/sync`],
      ["GET", `/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/revisions`],
      ["GET", `/api/repositories/${fixture.repositoryId}/architecture`],
      ["GET", `/api/repositories/${fixture.repositoryId}/revisions`],
      ["GET", `/api/repositories/${fixture.repositoryId}/modules/billing-engine`],
      ["GET", `/api/repositories/${fixture.repositoryId}/edges/billing-to-ledger`],
      ["GET", `/api/repositories/${fixture.repositoryId}/path?from=billing-engine&to=ledger-postgres`],
    ];
    for (const [method, endpoint] of paths) {
      const result = await bPage.evaluate(async ({ url, method }) => {
        const response = await fetch(url, { method, headers: method === "POST" ? { "content-type": "application/json" } : undefined, body: method === "POST" ? "{}" : undefined, cache: "no-store" });
        return { status: response.status, text: await response.text() };
      }, { url: `${baseUrl}${endpoint}`, method });
      assert([401, 403, 404].includes(result.status), `${method} ${endpoint} returned ${result.status}: ${result.text}`);
      for (const secret of ["acme/checkout-platform", "Require HMAC timestamp", "assertWebhookFreshness", "Maya Lin", "4815162342", fixture.headSha, "19 commits", "billing-engine"]) {
        assert(!result.text.includes(secret), `${endpoint} leaked ${secret}`);
      }
    }
    await bPage.goto(`${baseUrl}/dashboard/architecture?workspace=${fixture.workspaceId}&repo=${fixture.repositoryId}&base=${fixture.changedSha}&head=${fixture.headSha}`, { waitUntil: "networkidle" });
    const text = await bPage.locator("body").innerText();
    assert(!text.includes("acme/checkout-platform"));
    for (const secret of ["Compare indexed revisions", "19 commits", "billing-engine", fixture.headSha, fixture.changedSha]) assert(!text.includes(secret));
  });

  await e2e("authorized Evolution detail and diff endpoints return data", async () => {
    for (const suffix of ["", "/diff"]) {
      const response = await aPage.evaluate(async (url) => {
        const res = await fetch(url, { cache: "no-store" });
        return { status: res.status, body: await res.json() };
      }, `${baseUrl}/api/workspaces/${fixture.workspaceId}/repositories/${fixture.repositoryId}/evolution/commits/${fixture.changedSha}${suffix}`);
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
  });

  await e2e("commit patches and generated summaries are not stored", async () => {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const result = await pool.query("SELECT to_regclass('public.\"CommitSummary\"') AS table_name");
      assert.equal(result.rows[0].table_name, null);
      const columns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='Commit'");
      assert(!columns.rows.some((row) => row.column_name === "summary"));
      const fileColumns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='CommitFile'");
      assert(!fileColumns.rows.some((row) => row.column_name === "patch" || row.column_name === "diff"));
    } finally { await pool.end(); }
  });

} finally {
  await accountA?.context.close();
  await accountB?.context.close();
  await browser.close();
}

const summary = { passed: run.filter((row) => row.ok).length, failed: run.filter((row) => !row.ok).length };
await writeFile(path.join(output, "e2e-results.json"), JSON.stringify({ summary, results: run }, null, 2));
console.log(`RESULT ${JSON.stringify(summary)}`);
if (summary.failed > 0) process.exitCode = 1;
