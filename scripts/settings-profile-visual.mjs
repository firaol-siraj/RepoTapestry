import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { chromium } from "playwright";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.join(root, "artifacts", "settings-profile");
const baseUrl = process.env.SETTINGS_PROFILE_PREVIEW_URL ?? "http://127.0.0.1:3102/dashboard/settings/preview/profile";
const referenceUrl = pathToFileURL(path.join(root, "design/stitch/settings-profile-preferences.html")).href;
const sizes = [
  { label: "1174x734", viewport: { width: 1468, height: 918 }, deviceScaleFactor: 0.8, scale: "device" },
  { label: "1440x900", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, scale: "css" },
  { label: "1920x938", viewport: { width: 1920, height: 938 }, deviceScaleFactor: 1, scale: "css" },
];

await fs.mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const errors = [];

async function screenshotDiff(referencePage, targetPage, name) {
  const referencePath = path.join(outputDir, `${name}-reference.png`);
  const targetPath = path.join(outputDir, `${name}-preview.png`);
  await referencePage.screenshot({ path: referencePath, scale: "device", caret: "initial" });
  await targetPage.screenshot({ path: targetPath, scale: "device", caret: "initial" });
  const reference = await sharp(referencePath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const target = await sharp(targetPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (reference.info.width !== target.info.width || reference.info.height !== target.info.height) {
    throw new Error(`${name} screenshot dimensions differ: ${reference.info.width}x${reference.info.height} vs ${target.info.width}x${target.info.height}`);
  }
  const diff = Buffer.alloc(reference.data.length);
  let total = 0;
  for (let index = 0; index < reference.data.length; index += 1) {
    const delta = Math.abs(reference.data[index] - target.data[index]);
    total += delta;
    diff[index] = Math.min(255, delta * 3);
  }
  const mean = total / reference.data.length;
  await sharp(diff, { raw: { width: reference.info.width, height: reference.info.height, channels: 3 } }).png().toFile(path.join(outputDir, `${name}-pixel-diff.png`));
  await sharp({ create: { width: reference.info.width * 2, height: reference.info.height, channels: 3, background: "#ffffff" } })
    .composite([{ input: referencePath, left: 0, top: 0 }, { input: targetPath, left: reference.info.width, top: 0 }])
    .png()
    .toFile(path.join(outputDir, `${name}-side-by-side.png`));
  return mean;
}

try {
  for (const size of sizes) {
    const context = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: size.deviceScaleFactor });
    const page = await context.newPage();
    page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Profile & Preferences", exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);

    if (size.label === "1174x734") {
      const referencePage = await context.newPage();
      await referencePage.goto(referenceUrl, { waitUntil: "domcontentloaded" });
      await Promise.race([referencePage.evaluate(() => document.fonts.ready), new Promise((resolve) => setTimeout(resolve, 3_000))]);
      const topDiff = await screenshotDiff(referencePage, page, "profile-top-1174x734");
      await referencePage.locator("main").evaluate((element) => { element.scrollTop = 520; });
      await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 520; });
      await page.waitForTimeout(120);
      await referencePage.waitForTimeout(120);
      const scrolledDiff = await screenshotDiff(referencePage, page, "profile-scrolled-1174x734");
      process.stdout.write(`1174x734 mean absolute RGB diff: top ${topDiff.toFixed(2)}, scrolled ${scrolledDiff.toFixed(2)}\n`);
      await referencePage.close();

      const nameInput = page.getByRole("textbox", { name: "Full name" });
      await page.locator("form").evaluate((form) => { form.noValidate = true; });
      await nameInput.fill("   ");
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByRole("alert").filter({ hasText: "Enter your name." }).waitFor();
      await nameInput.fill("Maya Lin");
      await nameInput.fill("Maya L Lin");
      if (await page.getByRole("button", { name: "Save changes" }).isDisabled()) throw new Error("Profile save did not enable after a name edit.");
      await page.getByRole("button", { name: "Cancel" }).click();
      if (await nameInput.inputValue() !== "Maya Lin") throw new Error("Cancel did not restore the saved preview name.");
      await nameInput.fill("Maya Lin Preview");
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByRole("status").filter({ hasText: "Preview changes saved locally" }).waitFor();
      await page.keyboard.press("Control+k");
      await page.getByRole("dialog", { name: "Search codebase" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: "Search codebase" }).waitFor({ state: "hidden" });

      await nameInput.fill("Maya Lin Unsaved");
      let navigationPrompt = "";
      page.once("dialog", async (dialog) => {
        navigationPrompt = dialog.message();
        await dialog.dismiss();
      });
      await page.getByRole("link", { name: "General", exact: true }).click();
      await page.waitForTimeout(100);
      if (!navigationPrompt.includes("unsaved profile changes") || !page.url().includes("/dashboard/settings/preview/profile")) {
        throw new Error("Unsaved navigation did not show its confirmation or remain on the profile page.");
      }
      page.once("dialog", async (dialog) => { await dialog.accept(); });
      await page.getByRole("link", { name: "General", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/dashboard/settings/preview");
      process.stdout.write("Passed: profile validation, dirty/cancel/save preview flow, command palette, and unsaved-navigation confirmation.\n");

      await page.goto(`${baseUrl}?noWorkspace=1`, { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: "Profile & Preferences", exact: true }).waitFor();
      if (await page.getByRole("heading", { name: "WORKSPACE", exact: true }).count()) throw new Error("Workspace settings group should be hidden when the account has no workspace.");
      if (await page.getByRole("heading", { name: "Create or join a workspace" }).count()) throw new Error("Account Profile page was blocked by the workspace empty state.");
      await page.screenshot({ path: path.join(outputDir, "profile-no-workspace-1174x734.png"), scale: "device", caret: "initial" });
      await page.close();
    } else {
      await page.screenshot({ path: path.join(outputDir, `profile-top-${size.label}.png`), scale: size.scale, caret: "initial" });
      await page.close();
    }
    await context.close();
  }

  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  process.stdout.write(`Captured profile preview screenshots and comparison artifacts in ${path.relative(root, outputDir)}.\n`);
  process.stdout.write("Passed: fixture route, no-workspace account shell, validation, dirty/cancel/save behavior, command palette, unsaved-navigation confirmation, and zero app console/page errors.\n");
} finally {
  await browser.close();
}
