import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import http from "node:http";
import { mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Pool } from "pg";
import { chromium } from "playwright";
import lighthouse from "lighthouse";
import { launch as launchChrome } from "chrome-launcher";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDistDir = `.next-workspaces-e2e-${process.pid}`;
const tempDistPath = path.join(projectRoot, tempDistDir);
const port = Number(process.env.WORKSPACES_E2E_PORT ?? 3182);
const baseUrl = `http://127.0.0.1:${port}`;
const databaseUrl = process.env.WORKSPACES_E2E_DATABASE_URL ?? "postgresql://postgres@127.0.0.1:16544/repotapestry_fr02_test";
const parsedDbUrl = new URL(databaseUrl);
if (databaseUrl !== "postgresql://postgres@127.0.0.1:16544/repotapestry_fr02_test" || parsedDbUrl.port !== "16544") {
  throw new Error("WORKSPACES_E2E_DATABASE_URL must use the approved disposable FR-02 database on 127.0.0.1:16544.");
}
const secret = "workspaces-e2e-only-secret-that-is-long-enough";
const outputDir = path.join(projectRoot, "artifacts", "workspaces");
const db = new Pool({ connectionString: databaseUrl, max: 3, connectionTimeoutMillis: 5000 });
const results = [];
const browserErrors = [];
let expectedBadRequestConsoleErrors = 0;
let expectedConflictConsoleErrors = 0;
let mockGitHubServer;
let mockGitHubBaseUrl = "";
const tsconfigPath = path.join(projectRoot, "tsconfig.json");
let originalTsconfig = null;
let server;
let serverLog = "";
let browser;
let workspaceIds = [];
let inviterId;
let signupEmail;
let testUserId;
let signedContext;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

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

async function waitForServer() {
  const start = Date.now();
  while (Date.now() - start < 120_000) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`Next.js workspace e2e server exited before becoming ready. Recent server output: ${serverLog.slice(-2500)}`);
    try {
      const response = await fetch(`${baseUrl}/workspaces/preview/first-run`);
      if (response.status === 200) return;
    } catch {}
    await delay(500);
  }
  throw new Error(`Next.js workspace e2e server did not become ready within 120 seconds. Recent server output: ${serverLog.slice(-2500)}`);
}

async function verifyDisposableDatabase() {
  const result = await db.query(
    "SELECT current_database() AS current_database, inet_server_port() AS inet_server_port, current_setting('data_directory') AS data_directory",
  );
  const identity = result.rows[0];
  assert(identity?.current_database === "repotapestry_fr02_test", "E2E database name does not match the approved scratch database");
  assert(Number(identity?.inet_server_port) === 16544, "E2E database is not on port 16544");
  assert(identity?.data_directory === "/home/firaol/pg-fr02", "E2E database data directory is not /home/firaol/pg-fr02");
}

async function waitForVerificationCode(email) {
  const escapedEmail = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`Verification code to ${escapedEmail}: (\\d{6})`);
  const start = Date.now();
  while (Date.now() - start < 20_000) {
    const match = serverLog.match(pattern);
    if (match) return match[1];
    await delay(100);
  }
  throw new Error("Development email sender did not produce a verification code.");
}

function watchPage(page) {
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      const consoleText = message.text();
      if (expectedBadRequestConsoleErrors > 0 && /status of 400 \(Bad Request\)/.test(consoleText)) {
        expectedBadRequestConsoleErrors -= 1;
        return;
      }
      if (expectedConflictConsoleErrors > 0 && /status of 409 \(Conflict\)/.test(consoleText)) {
        expectedConflictConsoleErrors -= 1;
        return;
      }
      browserErrors.push(consoleText.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[email]").replace(/https?:\/\/\S+/g, "[url]"));
    }
  });
  return page;
}

async function seedInvitation(workspaceId, email) {
  inviterId = `workspace_inviter_${process.pid}`;
  const invitationId = `workspace_invitation_${process.pid}`;
  await db.query(
    `INSERT INTO "User" ("id", "email", "name", "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, NOW(), NOW())`,
    [inviterId, `workspace-inviter-${process.pid}@example.test`, "Invitation Owner"],
  );
  await db.query(
    `INSERT INTO "Workspace" ("id", "name", "slug", "createdAt", "updatedAt") VALUES ($1, $2, $3, NOW(), NOW())`,
    [workspaceId, "Invited Workspace", `workspace-invited-${process.pid}`],
  );
  await db.query(
    `INSERT INTO "WorkspaceMember" ("id", "workspaceId", "userId", "role", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'OWNER', NOW(), NOW())`,
    [`workspace_inviter_member_${process.pid}`, workspaceId, inviterId],
  );
  await db.query(
    `INSERT INTO "WorkspaceInvitation" ("id", "workspaceId", "emailNormalized", "role", "tokenHash", "status", "expiresAt", "invitedById", "createdAt") VALUES ($1, $2, $3, 'MEMBER', $4, 'PENDING', NOW() + INTERVAL '2 days', $5, NOW())`,
    [invitationId, workspaceId, email.toLowerCase(), createHash("sha256").update(`fixture-only-${process.pid}`).digest("hex"), inviterId],
  );
  workspaceIds.push(workspaceId);
  return { workspaceId, invitationId };
}

async function useRepositoryFonts(page) {
  const [commissioner, overpass, redHatMono] = await Promise.all([
    readFile(path.join(projectRoot, "src/app/fonts/Commissioner-latin.woff2")),
    readFile(path.join(projectRoot, "src/app/fonts/Overpass-latin.woff2")),
    readFile(path.join(projectRoot, "src/app/fonts/RedHatMono-latin.woff2")),
  ]);
  await page.addStyleTag({ content: `
    @font-face { font-family: Commissioner; src: url(data:font/woff2;base64,${commissioner.toString("base64")}) format("woff2"); font-weight: 400 700; }
    @font-face { font-family: Overpass; src: url(data:font/woff2;base64,${overpass.toString("base64")}) format("woff2"); font-weight: 400 700; }
    @font-face { font-family: "Red Hat Mono"; src: url(data:font/woff2;base64,${redHatMono.toString("base64")}) format("woff2"); font-weight: 400 700; }
  ` });
}

async function startMockGitHubApiServer() {
  const repoPayload = JSON.stringify({
    id: 23879823,
    name: "is",
    full_name: "sindresorhus/is",
    description: "Type check values: `typeof` with superpowers",
    private: false,
    visibility: "public",
    default_branch: "main",
    html_url: "https://github.com/sindresorhus/is",
    owner: { login: "sindresorhus" },
  });
  mockGitHubServer = http.createServer((req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && (reqPath === "/repos/sindresorhus/is" || reqPath === "/repositories/23879823")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(repoPayload);
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Not Found" }));
  });
  await new Promise((resolve) => mockGitHubServer.listen(0, "127.0.0.1", resolve));
  const address = mockGitHubServer.address();
  mockGitHubBaseUrl = `http://127.0.0.1:${address.port}`;
}

async function main() {
  await verifyDisposableDatabase();
  originalTsconfig = await readFile(tsconfigPath, "utf8");
  if (process.env.LIVE_GITHUB_E2E !== "1") {
    await startMockGitHubApiServer();
  }
  await rm(tempDistPath, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });

  // This project uses the Next.js Turbopack CSS loader from next.config.ts.
  // Running with --webpack serves Tailwind's base layer but omits discovered
  // utilities, so use the project's normal Next.js dev bundler here.
  server = spawn(process.execPath, [path.join(projectRoot, "node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      WORKSPACES_E2E_DIST_DIR: tempDistDir,
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: baseUrl,
      SNAPSHOT_STORAGE_DIR: path.join(os.tmpdir(), `repotapestry-workspaces-snapshots-${process.pid}`),
      GITHUB_CLIENT_ID: "",
      GITHUB_CLIENT_SECRET: "",
      ...(mockGitHubBaseUrl ? { GITHUB_API_BASE_URL: mockGitHubBaseUrl } : {}),
      RESEND_API_KEY: "",
      EMAIL_FROM: "",
      TERMS_URL: "",
      PRIVACY_URL: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => { serverLog += chunk.toString(); });
  server.stderr.on("data", (chunk) => { serverLog += chunk.toString(); });
  await waitForServer();
  browser = await chromium.launch({ headless: true });

  await record("preview routes render first-run and returning states and capture desktop/mobile screenshots", async () => {
    const context = await browser.newContext({ viewport: { width: 1467, height: 917 }, deviceScaleFactor: 1 });
    const page = watchPage(await context.newPage());
    const first = await page.goto(`${baseUrl}/workspaces/preview/first-run`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    assert(first?.status() === 200, `first-run preview returned ${first?.status()}`);
    await page.getByRole("heading", { name: "Create your first workspace" }).waitFor();
    await page.waitForLoadState("networkidle");
    await page.waitForFunction(() => getComputedStyle(document.querySelector("main") ?? document.body).maxWidth === "720px");
    await page.screenshot({ path: path.join(outputDir, "first-run-app-1467x917.png") });
    const firstReference = await context.newPage();
    await firstReference.route(/https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, (route) => route.abort());
    const firstReferenceResponse = await firstReference.goto(pathToFileURL(path.join(projectRoot, "design/stitch/workspaces-first-run.html")).toString(), { waitUntil: "domcontentloaded", timeout: 20_000 });
    assert(firstReferenceResponse?.status() === 200, "first-run Stitch HTML could not be opened");
    await useRepositoryFonts(firstReference);
    await firstReference.waitForFunction(() => getComputedStyle(document.querySelector("main") ?? document.body).maxWidth === "720px");
    await firstReference.screenshot({ path: path.join(outputDir, "first-run-stitch-1467x917.png") });
    await firstReference.close();
    await page.goto(`${baseUrl}/workspaces/preview/returning`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.getByRole("heading", { name: "Your workspaces" }).waitFor();
    await page.waitForLoadState("networkidle");
    await page.waitForFunction(() => getComputedStyle(document.querySelector("main") ?? document.body).maxWidth === "720px");
    await page.screenshot({ path: path.join(outputDir, "returning-app-1467x917.png") });
    const returningReference = await context.newPage();
    await returningReference.route(/https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, (route) => route.abort());
    const returningReferenceResponse = await returningReference.goto(pathToFileURL(path.join(projectRoot, "design/stitch/workspaces-returning.html")).toString(), { waitUntil: "domcontentloaded", timeout: 20_000 });
    assert(returningReferenceResponse?.status() === 200, "returning Stitch HTML could not be opened");
    await useRepositoryFonts(returningReference);
    await returningReference.waitForFunction(() => getComputedStyle(document.querySelector("main") ?? document.body).maxWidth === "720px");
    await returningReference.screenshot({ path: path.join(outputDir, "returning-stitch-1467x917.png") });
    await returningReference.close();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/workspaces/preview/returning`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.getByRole("heading", { name: "Your workspaces" }).waitFor();
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: path.join(outputDir, "returning-app-mobile-390x844.png"), fullPage: true });
    await context.close();
  });

  await record("Lighthouse accessibility scores are 100 on both preview states", async () => {
    const chrome = await launchChrome({
      chromePath: chromium.executablePath(),
      chromeFlags: ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      for (const state of ["first-run", "returning"]) {
        const report = await lighthouse(`${baseUrl}/workspaces/preview/${state}`, {
          port: chrome.port,
          output: "json",
          onlyCategories: ["accessibility"],
        });
        const score = Math.round((report?.lhr.categories.accessibility.score ?? 0) * 100);
        await writeFile(path.join(outputDir, `lighthouse-${state}.json`), report?.report ?? "{}");
        console.log(`LIGHTHOUSE ${state} accessibility: ${score}`);
        assert(score === 100, `${state} accessibility scored ${score}, expected 100`);
      }
    } finally {
      await chrome.kill();
    }
  });

  signupEmail = `workspace-e2e-${process.pid}@example.test`;
  signedContext = await browser.newContext({ viewport: { width: 1467, height: 917 }, deviceScaleFactor: 1 });
  const page = watchPage(await signedContext.newPage());
  await record("unauthenticated workspaces redirects to sign-in with a return path", async () => {
    await page.goto(`${baseUrl}/workspaces`, { waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.pathname === "/sign-in", { timeout: 10_000 });
    assert(new URL(page.url()).searchParams.get("next") === "/workspaces", "sign-in redirect did not preserve /workspaces");
  });

  await record("verified first-run account can create its first workspace using keyboard-only navigation", async () => {
    await page.goto(`${baseUrl}/sign-up`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Full name").fill("Workspace E2E User");
    await page.getByLabel("Work email").fill(signupEmail);
    await page.getByLabel("Password", { exact: true }).fill("WorkspaceSecure9");
    await page.getByRole("textbox", { name: "Confirm password" }).fill("WorkspaceSecure9");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL((url) => url.pathname === "/verify-email", { timeout: 30_000 });
    const code = await waitForVerificationCode(signupEmail);
    for (const [index, digit] of code.split("").entries()) await page.getByLabel(`Verification code digit ${index + 1}`).fill(digit);
    await page.getByRole("button", { name: "Verify email" }).click();
    await page.waitForURL((url) => url.pathname === "/auth/welcome", { timeout: 30_000 });
    await page.getByRole("link", { name: "Continue to RepoTapestry" }).click();
    await page.waitForURL((url) => url.pathname === "/workspaces", { timeout: 30_000 });
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: path.join(outputDir, "first-run-live-1467x917.png"), fullPage: true });

    for (let index = 0; index < 20 && !(await page.getByLabel("Workspace name").evaluate((input) => input === document.activeElement).catch(() => false)); index += 1) {
      await page.keyboard.press("Tab");
    }
    assert(await page.getByLabel("Workspace name").evaluate((input) => input === document.activeElement), "keyboard tab sequence did not reach Workspace name");
    const firstWorkspaceName = `First Workspace ${process.pid}`;
    await page.keyboard.type(firstWorkspaceName);
    await page.keyboard.press("Tab");
    assert(await page.getByLabel("Workspace URL").evaluate((input) => input === document.activeElement), "keyboard tab sequence did not reach Workspace URL");
    await page.keyboard.press("Tab");
    const createResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/workspaces") && response.request().method() === "POST");
    await page.keyboard.press("Enter");
    const createResponse = await createResponsePromise;
    const createText = await createResponse.text();
    assert(createResponse.status() === 201, `first workspace create returned ${createResponse.status()}: ${createText}`);
    const createBody = JSON.parse(createText);
    workspaceIds.push(createBody.workspace.id);
    assert(createBody.redirectTo.includes("/dashboard/settings/github"), "create did not route to GitHub setup for a disconnected account");
    await page.waitForURL((url) => url.pathname === "/dashboard/settings/github", { timeout: 30_000 });
    assert(new URL(page.url()).searchParams.get("workspace") === createBody.workspace.id, "GitHub settings redirect omitted the new workspace");
    const dbUser = await db.query(`SELECT "id" FROM "User" WHERE "email" = $1`, [signupEmail]);
    assert(dbUser.rows.length === 1, "created account was not found");
    testUserId = dbUser.rows[0].id;
    const membership = await db.query(`SELECT role FROM "WorkspaceMember" WHERE "workspaceId" = $1 AND "userId" = $2`, [createBody.workspace.id, testUserId]);
    assert(membership.rows[0]?.role === "OWNER", "creator membership was not OWNER");

    await record("disconnected workspace owner imports and tracks a public GitHub URL", async () => {
      const workspaceId = createBody.workspace.id;
      await page.goto(`${baseUrl}/dashboard/repositories/new?workspace=${encodeURIComponent(workspaceId)}`, { waitUntil: "domcontentloaded" });
      const importSection = page.getByRole("region", { name: "Import repository by GitHub URL" });
      const repositoryUrlInput = importSection.getByLabel("GitHub repository URL");
      await page.getByRole("region", { name: "GitHub not connected" }).getByRole("button", { name: "Connect GitHub" }).waitFor();

      await repositoryUrlInput.fill("https://github.com.evil.invalid/sindresorhus/is");
      const invalidResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/workspaces/${workspaceId}/repositories/import`) && response.request().method() === "POST");
      expectedBadRequestConsoleErrors += 1;
      await importSection.getByRole("button", { name: "Import repository" }).click();
      const invalidResponse = await invalidResponsePromise;
      assert(invalidResponse.status() === 400, `invalid URL returned ${invalidResponse.status()}, expected 400`);
      await page.getByRole("alert").filter({ hasText: /github.com|repository URL/i }).waitFor();
      expectedBadRequestConsoleErrors = 0;

      await repositoryUrlInput.fill("https://github.com/sindresorhus/is");
      const importResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/workspaces/${workspaceId}/repositories/import`) && response.request().method() === "POST");
      await importSection.getByRole("button", { name: "Import repository" }).click();
      const importResponse = await importResponsePromise;
      const importText = await importResponse.text();
      assert(importResponse.status() === 202, `public URL import returned ${importResponse.status()}: ${importText}`);
      const importPayload = JSON.parse(importText);
      assert(importPayload.repository?.fullName === "sindresorhus/is", "import response returned an unexpected repository");
      assert(importPayload.job?.kind === "MANUAL" && importPayload.job?.phase === "QUEUED", "import response omitted the queued MANUAL job");
      assert(importPayload.deduplicated === false, "new public URL import was unexpectedly deduplicated");

      const queuedRows = await db.query(
        `SELECT r."visibility", r."syncUserId", j."kind", j."status", j."phase"
         FROM "Repository" r JOIN "RepositoryIndexJob" j
           ON j."repositoryId" = r."id" AND j."workspaceId" = r."workspaceId"
         WHERE r."id" = $1 AND j."id" = $2`,
        [importPayload.repository.id, importPayload.job.id],
      );
      assert(queuedRows.rows[0]?.visibility === "PUBLIC", "public repository visibility was not persisted");
      assert(queuedRows.rows[0]?.syncUserId === null, "public URL import unexpectedly required or stored an OAuth sync user");
      assert(queuedRows.rows[0]?.kind === "MANUAL" && ["PENDING", "PROCESSING"].includes(queuedRows.rows[0]?.status), "repository import did not persist an active MANUAL job");

      await page.waitForURL((url) => url.pathname === `/workspaces/${workspaceId}/repositories/${importPayload.repository.id}`, { timeout: 30_000 });
      const ingestionStatus = page.getByRole("region", { name: "Ingestion status" });
      await ingestionStatus.waitFor({ state: "visible", timeout: 30_000 });
      await ingestionStatus.getByText(/Queued|Ingesting|Codebase intelligence is ready|Ingestion failed/i).first().waitFor({ timeout: 30_000 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("region", { name: "Ingestion status" }).getByText(/Queued|Ingesting|Codebase intelligence is ready|Ingestion failed/i).first().waitFor({ timeout: 30_000 });
      const afterReload = await page.evaluate(async ({ workspaceId: expectedWorkspaceId, repositoryId, jobId }) => {
        const response = await fetch(`/api/workspaces/${expectedWorkspaceId}/repositories/${repositoryId}/jobs/${jobId}`, { cache: "no-store" });
        return { status: response.status, body: await response.json() };
      }, { workspaceId, repositoryId: importPayload.repository.id, jobId: importPayload.job.id });
      assert(afterReload.status === 200 && afterReload.body.job?.id === importPayload.job.id, "repository details did not restore the same job after reload");
      const observedJobStates = [];
      const completionDeadline = Date.now() + 180_000;
      let terminalJob = null;
      while (Date.now() < completionDeadline) {
        const observed = await page.evaluate(async ({ workspaceId: expectedWorkspaceId, repositoryId, jobId }) => {
          const response = await fetch(`/api/workspaces/${expectedWorkspaceId}/repositories/${repositoryId}/jobs/${jobId}`, { cache: "no-store" });
          return { ok: response.ok, body: await response.json() };
        }, { workspaceId, repositoryId: importPayload.repository.id, jobId: importPayload.job.id });
        const job = observed.body?.job;
        if (observed.ok && job) {
          const state = `${job.status}/${job.phase}/attempt-${job.attemptCount}/files-${job.processedFiles}`;
          if (observedJobStates.at(-1) !== state && observedJobStates.length < 40) observedJobStates.push(state);
          if (job.status === "COMPLETED" || job.status === "FAILED") {
            terminalJob = job;
            break;
          }
        }
        await delay(1_000);
      }
      if (!terminalJob) {
        const diagnostics = await db.query(
          `SELECT j."status", j."phase", j."attemptCount", r."indexingStatus",
                  EXTRACT(EPOCH FROM (NOW() - r."indexingHeartbeatAt"))::int AS "heartbeatAgeSeconds",
                  (j."lastError" IS NOT NULL) AS "hasJobError"
           FROM "RepositoryIndexJob" j
           JOIN "Repository" r ON r."id" = j."repositoryId" AND r."workspaceId" = j."workspaceId"
           WHERE j."id" = $1 AND j."workspaceId" = $2`,
          [importPayload.job.id, workspaceId],
        );
        const job = diagnostics.rows[0];
        throw new Error(`public clone did not reach a terminal state; API states: ${observedJobStates.join(", ") || "none"}; database state: ${job ? `${job.status}/${job.phase}, attempt ${job.attemptCount}, repository ${job.indexingStatus}, heartbeat age ${job.heartbeatAgeSeconds ?? "unknown"}s, error recorded ${job.hasJobError}` : "job disappeared"}`);
      }
      const terminal = await page.evaluate(async ({ workspaceId: expectedWorkspaceId, repositoryId, jobId }) => {
        const response = await fetch(`/api/workspaces/${expectedWorkspaceId}/repositories/${repositoryId}/jobs/${jobId}`, { cache: "no-store" });
        return await response.json();
      }, { workspaceId, repositoryId: importPayload.repository.id, jobId: importPayload.job.id });
      assert(terminalJob.status === "COMPLETED", `real public GitHub clone ended ${terminalJob.status}: ${terminalJob.lastError ?? "no job error"}; observations: ${observedJobStates.join(", ")}`);
      assert(terminal.job?.status === "COMPLETED", `job status changed after completion: ${terminal.job?.status ?? "unavailable"}; observations: ${observedJobStates.join(", ")}`);
      await page.getByText("Codebase intelligence is ready").waitFor({ timeout: 15_000 });

      const persisted = await db.query(
        `SELECT r."indexingStatus", r."syncUserId", r."contentCommitSha",
                rr."commitSha" AS "revisionCommitSha", j."status" AS "jobStatus", j."commitSha" AS "jobCommitSha",
                (SELECT COUNT(*)::int FROM "RepositoryFile" f WHERE f."repositoryId" = r."id") AS "fileCount",
                (SELECT COUNT(*)::int FROM "GraphNode" n WHERE n."repositoryId" = r."id") AS "nodeCount",
                (SELECT COUNT(*)::int FROM "GraphSnapshot" g WHERE g."repositoryId" = r."id") AS "graphSnapshotCount"
         FROM "Repository" r
         JOIN "RepositoryIndexJob" j ON j."repositoryId" = r."id" AND j."workspaceId" = r."workspaceId"
         LEFT JOIN "RepositoryRevision" rr ON rr."id" = r."currentRevisionId" AND rr."repositoryId" = r."id"
         WHERE r."id" = $1 AND j."id" = $2`,
        [importPayload.repository.id, importPayload.job.id],
      );
      const indexed = persisted.rows[0];
      assert(indexed?.indexingStatus === "READY" && indexed.jobStatus === "COMPLETED", "repository did not finish in READY state");
      assert(indexed.syncUserId === null, "public repository indexing depended on a GitHub OAuth account");
      assert(typeof indexed.jobCommitSha === "string" && /^[0-9a-f]{40}$/i.test(indexed.jobCommitSha), "worker did not record the actual clone commit SHA");
      assert(indexed.contentCommitSha === indexed.jobCommitSha && indexed.revisionCommitSha === indexed.jobCommitSha, "repository, revision and job commit SHAs do not match");
      assert(indexed.fileCount > 0 && indexed.graphSnapshotCount === 1 && indexed.nodeCount > 0, "real source files and parsed graph were not persisted");

      expectedConflictConsoleErrors += 1;
      const duplicate = await page.evaluate(async ({ workspaceId: expectedWorkspaceId }) => {
        const response = await fetch(`/api/workspaces/${expectedWorkspaceId}/repositories/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "https://github.com/sindresorhus/is" }),
        });
        return { status: response.status, body: await response.json() };
      }, { workspaceId });
      assert(duplicate.status === 409, `duplicate import returned ${duplicate.status}, expected 409`);
      expectedConflictConsoleErrors = 0;
      const counts = await db.query(
        `SELECT (SELECT COUNT(*)::int FROM "Repository" WHERE "workspaceId" = $1 AND "fullName" = 'sindresorhus/is') AS repositories,
                (SELECT COUNT(*)::int FROM "RepositoryIndexJob" WHERE "workspaceId" = $1 AND "repositoryId" = $2) AS jobs`,
        [workspaceId, importPayload.repository.id],
      );
      assert(counts.rows[0]?.repositories === 1 && counts.rows[0]?.jobs === 1, "duplicate import created an extra repository or job");

      const cancelJobId = `fr04_cancel_${process.pid}`;
      await db.query(
        `INSERT INTO "RepositoryIndexJob" ("id", "workspaceId", "repositoryId", "requestedByUserId", "kind", "status", "phase", "availableAt", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, 'MANUAL', 'PENDING', 'QUEUED', NOW() + INTERVAL '5 minutes', NOW(), NOW())`,
        [cancelJobId, workspaceId, importPayload.repository.id, testUserId],
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      const cancelButton = page.getByRole("button", { name: "Cancel ingestion" });
      await cancelButton.waitFor({ timeout: 15_000 });
      const cancelResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/jobs/${cancelJobId}/cancel`) && response.request().method() === "POST");
      await cancelButton.click();
      const cancelResponse = await cancelResponsePromise;
      const cancelPayload = await cancelResponse.json();
      assert(cancelResponse.status() === 200 && cancelPayload.job?.status === "CANCELLED", "pending ingestion cancellation did not complete");
      await page.getByRole("status").filter({ hasText: "Repository ingestion cancelled." }).waitFor({ timeout: 10_000 });

      const failedJobId = `fr04_failed_${process.pid}`;
      await db.query(
        `UPDATE "Repository" SET "indexingStatus" = 'FAILED', "indexingError" = 'E2E failure-state fixture' WHERE "id" = $1`,
        [importPayload.repository.id],
      );
      await db.query(
        `INSERT INTO "RepositoryIndexJob" ("id", "workspaceId", "repositoryId", "requestedByUserId", "kind", "status", "phase", "completedAt", "lastError", "availableAt", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, 'MANUAL', 'FAILED', 'FAILED', NOW(), 'E2E failure-state fixture', NOW(), NOW(), NOW())`,
        [failedJobId, workspaceId, importPayload.repository.id, testUserId],
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByText("Ingestion failed", { exact: false }).first().waitFor({ timeout: 15_000 });
    });
  });

  await record("returning user can create a second workspace and open another workspace", async () => {
    await page.goto(`${baseUrl}/workspaces`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.getByRole("heading", { name: "Workspaces", exact: true }).waitFor();
    const newWorkspaceTrigger = page.getByRole("button", { name: /New workspace/ });
    await newWorkspaceTrigger.click();
    await page.getByLabel("Workspace name").first().waitFor({ state: "visible" });
    await page.getByLabel("Workspace name").first().fill(`Second Workspace ${process.pid}`);
    const secondCreateResponse = page.waitForResponse((candidate) => candidate.url().endsWith("/api/workspaces") && candidate.request().method() === "POST");
    await page.getByRole("button", { name: "Create workspace", exact: true }).first().click();
    const response = await secondCreateResponse;
    const responseText = await response.text();
    assert(response.status() === 201, `second workspace create returned ${response.status()}: ${responseText}`);
    const payload = JSON.parse(responseText);
    workspaceIds.push(payload.workspace.id);
    await page.waitForURL((url) => url.pathname === "/dashboard/settings/github", { timeout: 30_000 });

    const inviteTarget = await seedInvitation(`workspace-invited-target_${process.pid}`, signupEmail);
    await page.goto(`${baseUrl}/workspaces`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Invitations" }).waitFor();
    await page.screenshot({ path: path.join(outputDir, "returning-live-1467x917.png"), fullPage: true });
    const acceptResponsePromise = page.waitForResponse((candidate) => candidate.url().endsWith("/api/invitations/accept-by-id") && candidate.request().method() === "POST");
    await page.getByRole("button", { name: "Accept invitation" }).click();
    const acceptResponse = await acceptResponsePromise;
    const acceptText = await acceptResponse.text();
    assert(acceptResponse.status() === 200, `invitation acceptance returned ${acceptResponse.status()}: ${acceptText}`);
    const acceptance = JSON.parse(acceptText);
    assert(acceptance.workspaceId === inviteTarget.workspaceId, "invitation acceptance returned another workspace");
    await page.waitForURL((url) => url.pathname === "/dashboard" && url.searchParams.get("workspace") === inviteTarget.workspaceId, { timeout: 30_000 });
    const accepted = await db.query(`SELECT "status" FROM "WorkspaceInvitation" WHERE "id" = $1`, [inviteTarget.invitationId]);
    assert(accepted.rows[0]?.status === "ACCEPTED", "invitation did not become accepted");
    const acceptedMember = await db.query(`SELECT "role" FROM "WorkspaceMember" WHERE "workspaceId" = $1 AND "userId" = $2`, [inviteTarget.workspaceId, testUserId]);
    assert(acceptedMember.rows[0]?.role === "MEMBER", "accepted invitation did not add the signed-in user to the workspace");

    await page.goto(`${baseUrl}/workspaces`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Workspaces", exact: true }).waitFor();
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: path.join(outputDir, "returning-after-accept-1467x917.png"), fullPage: true });
    const directoryPayload = await page.evaluate(async () => await (await fetch("/api/workspaces")).json());
    const openButtons = page.getByRole("button", { name: /Open/ });
    assert(directoryPayload.workspaces?.length >= 3, `directory API returned ${directoryPayload.workspaces?.length ?? "no"} workspaces after invitation acceptance`);
    assert(await openButtons.count() >= 3, `expected all three permitted workspaces; found ${await openButtons.count()}`);
    await openButtons.nth(0).click();
    await page.waitForURL((url) => url.pathname === "/dashboard" && Boolean(url.searchParams.get("workspace")), { timeout: 30_000 });
    const openedWorkspaceId = new URL(page.url()).searchParams.get("workspace");
    assert(workspaceIds.includes(openedWorkspaceId), "open action selected an unexpected workspace");
  });

  await record("mobile create workspace sheet traps focus, closes on Escape and restores focus", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/workspaces`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.getByRole("heading", { name: "Workspaces", exact: true }).waitFor();
    const trigger = page.getByRole("button", { name: /New workspace/ });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Create workspace" });
    await dialog.waitFor();
    await page.waitForFunction(() => document.activeElement?.matches("input"));
    await page.keyboard.press("Shift+Tab");
    assert(await dialog.getByRole("button", { name: "Cancel", exact: true }).evaluate((button) => button === document.activeElement), "focus did not wrap from the first control to the last control");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert(await trigger.evaluate((button) => button === document.activeElement), "focus was not restored to the New workspace button");
    await trigger.click();
    await page.mouse.click(10, 100);
    await page.getByRole("dialog", { name: "Create workspace" }).waitFor({ state: "detached" });
    assert(await trigger.evaluate((button) => button === document.activeElement), "overlay close did not restore focus");
  });

  await record("account menu sign-out returns to sign-in", async () => {
    await page.getByRole("button", { name: /account menu/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.waitForURL((url) => url.pathname === "/sign-in", { timeout: 20_000 });
  });

  if (browserErrors.length > 0) {
    results.push({ name: "browser console and uncaught exceptions", passed: false, error: `${browserErrors.length} error(s) observed` });
    console.error(`FAIL browser console and uncaught exceptions: ${browserErrors.length} error(s) observed`);
    for (const error of browserErrors) console.error(`  ${error}`);
  } else {
    results.push({ name: "browser console and uncaught exceptions", passed: true });
    console.log("PASS browser console and uncaught exceptions");
  }

  const diff = spawn(process.env.PYTHON ?? "python3", [
    path.join(projectRoot, "scripts", "workspaces-visual-diff.py"),
    outputDir,
    path.join(outputDir, "first-run-stitch-1467x917.png"),
    path.join(outputDir, "first-run-app-1467x917.png"),
    path.join(outputDir, "returning-stitch-1467x917.png"),
    path.join(outputDir, "returning-app-1467x917.png"),
  ], { cwd: projectRoot, stdio: ["ignore", "inherit", "inherit"] });
  await new Promise((resolve, reject) => {
    diff.on("error", reject);
    diff.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`visual diff helper exited with ${code}`)));
  });

  const failures = results.filter((result) => !result.passed);
  console.log(`Workspace e2e: ${results.length - failures.length} passed, ${failures.length} failed.`);
  if (failures.length) process.exitCode = 1;
}

try {
  await main();
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      server.once("exit", () => { clearTimeout(timer); resolve(undefined); });
    });
  }
  if (signedContext) await signedContext.close().catch(() => {});
  if (workspaceIds.length) await db.query(`DELETE FROM "Workspace" WHERE "id" = ANY($1::text[])`, [workspaceIds]).catch(() => {});
  if (testUserId || inviterId) await db.query(`DELETE FROM "User" WHERE "id" = ANY($1::text[])`, [[testUserId, inviterId].filter(Boolean)]).catch(() => {});
  if (mockGitHubServer) await new Promise((resolve) => mockGitHubServer.close(() => resolve(undefined))).catch(() => {});
  if (originalTsconfig !== null) await writeFile(tsconfigPath, originalTsconfig, "utf8").catch(() => {});
  await db.end().catch(() => {});
  await rm(tempDistPath, { recursive: true, force: true }).catch(() => {});
}
