import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.join(projectRoot, "artifacts", "settings-github");
const baseUrl = process.env.SETTINGS_GITHUB_PREVIEW_URL ?? "http://127.0.0.1:3100/dashboard/settings/preview/github";
const sizes = [
  { width: 1174, height: 734, label: "1174x734" },
  { width: 1440, height: 900, label: "1440x900" },
  { width: 1920, height: 938, label: "1920x938" },
];

await fs.mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const errors = [];

try {
  for (const size of sizes) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 });
    page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const activeSettingsLink = page.locator('nav[aria-label="Settings"] a[aria-current="page"]');
    if (await activeSettingsLink.getAttribute("href") !== "/dashboard/settings/preview/github") {
      throw new Error("GitHub settings preview sub-navigation must remain on the fixture route.");
    }
    await page.screenshot({ path: path.join(outputDir, `github-top-${size.label}.png`) });
    if (size.label === "1174x734") {
      await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 560; });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(outputDir, "github-scrolled-1174x734.png") });

      await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 0; });
      await page.getByRole("button", { name: "Show all" }).click();
      await page.getByText("acme/legacy-tax").waitFor();
      await page.getByLabel("Filter repositories").fill("ledger");
      await page.getByText("acme/ledger-worker").waitFor();
      if (await page.locator("tbody tr").filter({ hasText: "acme/acme-platform" }).count()) throw new Error("Repository filter did not narrow the fixture rows.");
      await page.getByLabel("Filter repositories").fill("");

      await page.getByRole("button", { name: "Reconnect" }).click();
      await page.getByText("GitHub account linking is available on the authenticated page.").waitFor();
      await page.screenshot({ path: path.join(outputDir, "github-reconnect-feedback-1174x734.png") });

      await page.goto(`${baseUrl}?role=MEMBER`, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      if (await page.getByRole("button", { name: "Disconnect…" }).count()) throw new Error("Member preview can see the owner-only disconnect action.");
      await page.screenshot({ path: path.join(outputDir, "github-member-1174x734.png") });

      await page.goto(baseUrl, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Disconnect…" }).click();
      const dialog = page.getByRole("dialog", { name: "Disconnect GitHub" });
      await dialog.waitFor();
      const confirm = dialog.getByRole("button", { name: "Disconnect", exact: true });
      if (!(await confirm.isDisabled())) throw new Error("Disconnect was enabled before typed slug confirmation.");
      await dialog.getByLabel(/Type/).fill("acme-eng");
      if (await confirm.isDisabled()) throw new Error("Disconnect stayed disabled after exact slug confirmation.");
      await page.screenshot({ path: path.join(outputDir, "github-disconnect-modal-1174x734.png") });
      await dialog.getByRole("button", { name: "Cancel" }).click();
    }
    await page.close();
  }

  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  process.stdout.write(`Captured ${sizes.length + 4} viewport/state screenshots in ${path.relative(projectRoot, outputDir)}.\n`);
  process.stdout.write("Passed: owner/member visibility, Show all, client-side filter, reconnect feedback, typed-slug disconnect modal, no console errors or uncaught exceptions.\n");
} finally {
  await browser.close();
}
