import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const outputDir = path.resolve(process.env.SCREENSHOT_DIR ?? "artifacts/settings-indexing");
await mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
});
const errors = [];
let page = await browser.newPage({ viewport: { width: 1174, height: 734 }, deviceScaleFactor: 1 });
function watchPage(target) {
  target.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  target.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
}
watchPage(page);
let activeRole = null;

async function open(role = "OWNER") {
  if (activeRole !== null && activeRole !== role) {
    await page.close();
    page = await browser.newPage({ viewport: { width: 1174, height: 734 }, deviceScaleFactor: 1 });
    watchPage(page);
  }
  activeRole = role;
  await page.goto(`${baseUrl}/dashboard/settings/preview/indexing?role=${role}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1, name: "Indexing" }).waitFor();
}

async function capture(name, width = 1174, height = 734) {
  await page.setViewportSize({ width, height });
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.screenshot({ path: path.join(outputDir, name), fullPage: false, caret: "initial" });
}

try {
  await open();
  if (await page.getByRole("button", { name: "Save changes" }).isEnabled()) throw new Error("Clean page should start with Save changes disabled.");
  await capture("indexing-top-1174x734.png");
  await capture("indexing-top-1440x900.png", 1440, 900);
  await capture("indexing-top-1920x938.png", 1920, 938);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 258; });
  await page.waitForTimeout(250);
  await capture("indexing-scrolled-1440x900.png", 1440, 900);
  await page.setViewportSize({ width: 1174, height: 734 });
  await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 258; });
  await capture("indexing-scrolled-1174x734.png");
  await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 0; });

  const patterns = page.getByLabel("Workspace exclusion patterns");
  await patterns.fill("../secrets/**");
  await patterns.blur();
  await page.getByRole("alert").filter({ hasText: "Line 1:" }).waitFor();
  await capture("indexing-validation-error.png");

  await patterns.fill("src/**");
  if (!(await page.getByRole("button", { name: "Save changes" }).isEnabled())) throw new Error("Valid dirty settings should enable Save changes.");
  await capture("indexing-dirty.png");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("status").filter({ hasText: "Saved. Re-index to apply" }).waitFor();

  await page.getByLabel("Graph and revision history").selectOption("30");
  await page.getByRole("button", { name: "Save changes" }).click();
  const retentionDialog = page.getByRole("dialog", { name: "Reduce history retention?" });
  await retentionDialog.waitFor();
  await capture("indexing-retention-confirmation.png");
  await retentionDialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByLabel("Graph and revision history").selectOption("90");

  await page.getByRole("button", { name: "Re-index repositories using defaults" }).click();
  await page.getByRole("status").filter({ hasText: "Re-index request queued" }).waitFor();
  await page.getByText("Re-indexing 8 repositories…").waitFor();
  await capture("indexing-reindex-progress.png");

  await open("MEMBER");
  if (!(await page.getByRole("switch", { name: "Automatic indexing on new commits" }).isDisabled())) throw new Error("Members should see disabled indexing controls.");
  const memberTextarea = page.getByLabel("Workspace exclusion patterns");
  if (!(await memberTextarea.isDisabled())) throw new Error("Member settings should be read-only.");
  const memberReindex = page.getByRole("button", { name: "Re-index repositories using defaults" });
  if (!(await memberReindex.isDisabled())) throw new Error("Members should not be able to re-index.");
  await capture("indexing-read-only-member.png");

  await open("OWNER");
  await page.getByRole("button", { name: "View built-in defaults" }).click();
  await page.getByRole("heading", { name: "Built-in defaults" }).waitFor();
  await capture("indexing-built-in-defaults.png");

  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  console.log(`PASS: preview clean, dirty, validation, retention confirmation, re-index toast, read-only state and built-in disclosure; ${errors.length} browser errors; screenshots: ${outputDir}`);
} finally {
  await browser.close();
}
