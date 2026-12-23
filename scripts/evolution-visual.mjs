import { mkdir, access } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://localhost:3010";
const root = process.cwd();
const outDir = path.join(root, "artifacts", "evolution");
const referenceFiles = [
  "design/stitch/evolution-01-top.png",
  "design/stitch/evolution-02-scrolled.png",
];
await mkdir(outDir, { recursive: true });
const missing = [];
for (const reference of referenceFiles) {
  try { await access(path.join(root, reference)); } catch { missing.push(reference); }
}
console.log(missing.length ? `Reference images missing: ${missing.join(", ")}` : "Reference images found; diff generation is available.");

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
try {
  const context = await browser.newContext({ storageState: process.env.E2E_STORAGE_STATE || undefined });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(`[pageerror] ${error.message}`));
  for (const viewport of [{ width: 1920, height: 938 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`${baseUrl}/dashboard/evolution/preview`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.getByRole("heading", { name: "Change timeline" }).waitFor();
    const filename = `preview-${viewport.width}x${viewport.height}.png`;
    await page.screenshot({ path: path.join(outDir, filename), fullPage: false });
    console.log(`Captured ${filename}`);
  }
  await context.close();
} finally {
  await browser.close();
}
