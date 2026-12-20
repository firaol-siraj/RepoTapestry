import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(root, "artifacts", "auth-pages");
const port = 3177;
const externalBaseUrl = process.env.AUTH_VISUAL_BASE_URL;
const baseUrl = externalBaseUrl ?? `http://127.0.0.1:${port}`;
await mkdir(outputDir, { recursive: true });

const serverLog = path.join(outputDir, "next-dev.log");
const server = externalBaseUrl ? null : spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: root,
  env: {
    ...process.env,
    NODE_ENV: "development",
    NEXT_TELEMETRY_DISABLED: "1",
    DATABASE_URL: "postgresql://scratch:disabled@127.0.0.1:6543/repotapestry_scratch",
    BETTER_AUTH_SECRET: "auth-visual-test-secret-not-used-for-preview-123456789",
    BETTER_AUTH_URL: baseUrl,
    GITHUB_CLIENT_ID: "visual-preview-client",
    GITHUB_CLIENT_SECRET: "visual-preview-secret",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server?.stdout?.on("data", (chunk) => { log += chunk.toString(); });
server?.stderr?.on("data", (chunk) => { log += chunk.toString(); });
const logTimer = server ? setInterval(() => writeFile(serverLog, log).catch(() => undefined), 1000) : null;

async function waitForServer() {
  const start = Date.now();
  while (Date.now() - start < 90_000) {
    if (server && server.exitCode !== null) throw new Error(`Next dev exited early.\n${log}`);
    try {
      const response = await fetch(`${baseUrl}/auth-preview/sign-in`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Next dev did not become ready.\n${log}`);
}

const sizes = [
  { width: 1920, height: 938 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const errors = [];
const metrics = [];
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true });
  for (const size of sizes) {
    for (const pageName of ["sign-in", "sign-up"]) {
      const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
      page.on("console", (message) => { if (message.type() === "error") errors.push(`${pageName} ${size.width}x${size.height}: console ${message.text()}`); });
      page.on("pageerror", (error) => errors.push(`${pageName} ${size.width}x${size.height}: ${error.message}`));
      const response = await page.goto(`${baseUrl}/auth-preview/${pageName}`, { waitUntil: "networkidle" });
      await page.addStyleTag({ content: ".nextjs-portal { display: none !important; }" });
      if (!response?.ok()) errors.push(`${pageName} ${size.width}x${size.height}: HTTP ${response?.status()}`);
      const heading = page.locator("h1");
      if (await heading.count() !== 1) errors.push(`${pageName} ${size.width}x${size.height}: expected one h1`);
      const layout = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        scrollHeight: document.documentElement.scrollHeight,
        innerHeight: window.innerHeight,
        rightVisible: getComputedStyle(document.querySelector(".auth-right")).display !== "none",
      }));
      if (layout.scrollWidth > size.width) errors.push(`${pageName} ${size.width}x${size.height}: horizontal overflow ${layout.scrollWidth}`);
      if (size.width >= 768 && layout.scrollHeight > size.height + 1) errors.push(`${pageName} ${size.width}x${size.height}: desktop vertical overflow ${layout.scrollHeight}`);
      if (size.width < 1024 && layout.rightVisible) errors.push(`${pageName} ${size.width}x${size.height}: illustration visible below desktop breakpoint`);
      if (pageName === "sign-in") {
        const eye = page.getByRole("button", { name: "Show password" });
        await eye.click();
        if (await page.locator("#auth-password").getAttribute("type") !== "text") errors.push("sign-in: show password did not reveal value");
        await page.getByRole("button", { name: "Hide password" }).click();
      } else {
        await page.getByLabel("Password", { exact: true }).fill("SecurePass7");
        for (const requirement of ["8+ characters", "1 uppercase", "1 number"]) {
          const row = page.getByText(requirement, { exact: true });
          if (!(await row.evaluate((element) => element.classList.contains("is-valid")))) errors.push(`sign-up: ${requirement} did not turn valid`);
        }
        await page.locator("#auth-confirm-password").fill("SecurePass7");
        await page.getByRole("button", { name: "Show confirm password" }).click();
        if (await page.locator("#auth-confirm-password").getAttribute("type") !== "text") errors.push("sign-up: confirm password toggle did not reveal value");
      }
      if (size.width === 1480) {
        // Dedicated comparison size is rendered below; this branch intentionally stays empty.
      }
      await page.screenshot({ path: path.join(outputDir, `${pageName}-${size.width}x${size.height}.png`), fullPage: true });
      metrics.push({ page: pageName, viewport: `${size.width}x${size.height}`, ...layout });
      await page.close();
    }
  }

  for (const pageName of ["sign-in", "sign-up"]) {
    const page = await browser.newPage({ viewport: { width: 1480, height: 935 }, deviceScaleFactor: 1 });
    await page.goto(`${baseUrl}/auth-preview/${pageName}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: ".nextjs-portal { display: none !important; }" });
    const fullPath = path.join(outputDir, `${pageName}-1480x935.png`);
    await page.screenshot({ path: fullPath, fullPage: true });
    const scaledPath = path.join(outputDir, `${pageName}-scaled-0.8.png`);
    await sharp(fullPath).resize({ width: 1184, height: 748 }).png().toFile(scaledPath);

    const referencePath = path.join(root, "design", "stitch", `auth-${pageName}.png`);
    const refMeta = await sharp(referencePath).metadata();
    const crop = { left: 12, top: 12, width: Math.min(1174, refMeta.width - 12), height: Math.min(734, refMeta.height - 12) };
    const referenceCrop = await sharp(referencePath).extract(crop).png().toBuffer();
    const renderedCrop = await sharp(scaledPath).extract({ left: 0, top: 0, width: crop.width, height: crop.height }).png().toBuffer();
    const reference = await sharp(referenceCrop).removeAlpha().raw().toBuffer();
    const rendered = await sharp(renderedCrop).removeAlpha().raw().toBuffer();
    const diff = Buffer.alloc(reference.length);
    let total = 0;
    for (let index = 0; index < reference.length; index += 1) {
      const value = Math.abs(reference[index] - rendered[index]);
      diff[index] = value;
      total += value;
    }
    await sharp(diff, { raw: { width: crop.width, height: crop.height, channels: 3 } }).png().toFile(path.join(outputDir, `${pageName}-pixel-diff.png`));
    await sharp({ create: { width: crop.width * 2, height: crop.height, channels: 3, background: "#fff" } })
      .composite([{ input: referenceCrop, left: 0, top: 0 }, { input: renderedCrop, left: crop.width, top: 0 }])
      .png().toFile(path.join(outputDir, `${pageName}-side-by-side.png`));
    await writeFile(path.join(outputDir, `${pageName}-pixel-diff.txt`), `mean absolute channel difference (0–255): ${(total / reference.length).toFixed(3)}\nreference crop: ${JSON.stringify(crop)}\n`);
    await page.close();
  }
} catch (error) {
  errors.push(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  if (logTimer) clearInterval(logTimer);
  if (server) await writeFile(serverLog, log).catch(() => undefined);
  if (browser) await browser.close();
  server?.kill("SIGTERM");
}

await writeFile(path.join(outputDir, "smoke-metrics.json"), JSON.stringify({ metrics, errors }, null, 2));
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Auth preview browser smoke: ${metrics.length} viewport-page renders passed; no console errors or layout failures.`);
  for (const pageName of ["sign-in", "sign-up"]) {
    console.log(`${pageName}: ${await (await import("node:fs/promises")).readFile(path.join(outputDir, `${pageName}-pixel-diff.txt`), "utf8")}`);
  }
  console.log(`Screenshots and diffs: ${path.relative(root, outputDir)}`);
}
