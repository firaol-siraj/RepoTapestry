import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { chromium } from "playwright";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = process.env.SETTINGS_SECURITY_OUTPUT ?? "/tmp/repotapestry-settings-security";
const baseUrl = process.env.SETTINGS_SECURITY_PREVIEW_URL ?? "http://127.0.0.1:3102/dashboard/settings/preview/security";
const referenceTopSource = path.join(root, "design/stitch/security-01-top-reference.png");
const referenceScrolledSource = path.join(root, "design/stitch/security-02-scrolled-reference.png");
const viewport = { width: 1467, height: 917 };
const deviceScaleFactor = 0.8;
const errors = [];

await fs.mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true });

async function capture(page, name) {
  const output = path.join(outputDir, `${name}.png`);
  await page.screenshot({ path: output, scale: "device", caret: "initial" });
  return output;
}

async function cropReference(source, name) {
  const output = path.join(outputDir, `${name}.png`);
  await sharp(source).extract({ left: 5, top: 14, width: 1174, height: 734 }).png().toFile(output);
  return output;
}

async function compare(referencePath, targetPath, name) {
  const reference = await sharp(referencePath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const target = await sharp(targetPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(reference.info.width, target.info.width, `${name} widths differ`);
  assert.equal(reference.info.height, target.info.height, `${name} heights differ`);
  const diff = Buffer.alloc(reference.data.length);
  let sum = 0;
  for (let index = 0; index < reference.data.length; index += 1) {
    const delta = Math.abs(reference.data[index] - target.data[index]);
    sum += delta;
    diff[index] = Math.min(255, delta * 3);
  }
  await sharp(diff, { raw: { width: reference.info.width, height: reference.info.height, channels: 3 } }).png().toFile(path.join(outputDir, `${name}-diff.png`));
  await sharp({ create: { width: reference.info.width * 2, height: reference.info.height, channels: 3, background: "#fff" } })
    .composite([{ input: referencePath, left: 0, top: 0 }, { input: targetPath, left: reference.info.width, top: 0 }])
    .png().toFile(path.join(outputDir, `${name}-side-by-side.png`));
  return sum / reference.data.length;
}

try {
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  const page = await context.newPage();
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Security", exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);

  const referenceTop = await cropReference(referenceTopSource, "security-reference-top-1174x734");
  const previewTop = await capture(page, "security-preview-top-1174x734");
  const topDiff = await compare(referenceTop, previewTop, "security-top-1174x734");

  const referenceScrolled = await cropReference(referenceScrolledSource, "security-reference-scrolled-1174x734");
  await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 520; });
  await page.waitForTimeout(150);
  const previewScrolled = await capture(page, "security-preview-scrolled-1174x734");
  const scrolledDiff = await compare(referenceScrolled, previewScrolled, "security-scrolled-1174x734");
  process.stdout.write(`1174x734 mean absolute RGB diff: top ${topDiff.toFixed(2)}, scrolled ${scrolledDiff.toFixed(2)}\n`);

  assert.equal(await page.getByText("Authenticator app: Not set up", { exact: false }).count(), 1);
  assert.equal(await page.getByText(/1Password|8 of 8 unused|Verified Nov 12, 2026/i).count(), 0, "security preview showed the HTML's fake TOTP details");
  const comingSoonButtons = page.getByRole("button", { name: "Coming soon" });
  assert.equal(await comingSoonButtons.count(), 2);
  assert.equal(await comingSoonButtons.evaluateAll((buttons) => buttons.every((button) => button.disabled)), true);
  await page.getByRole("button", { name: "Revoke", exact: true }).first().click();
  await page.getByRole("dialog", { name: "Revoke this session?" }).getByRole("button", { name: "Revoke session" }).click();
  await page.getByRole("status").filter({ hasText: "Preview only" }).waitFor();
  assert.equal(await page.getByText("Safari 18 on macOS", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Chrome 131 on macOS", { exact: true }).count(), 1, "revoking another preview session removed the current session");
  await page.getByRole("button", { name: "Sign out of all other devices" }).click();
  await page.getByRole("dialog", { name: "Sign out of other devices?" }).getByRole("button", { name: "Sign out other devices" }).click();
  assert.equal(await page.getByText("Chrome 131 on macOS", { exact: true }).count(), 1, "signing out other preview sessions removed the current session");
  await page.getByRole("button", { name: "Change password" }).click();
  const passwordDialog = page.getByRole("dialog", { name: "Change password" });
  await passwordDialog.getByLabel("Current password").fill("preview-password");
  await passwordDialog.getByLabel("New password", { exact: true }).fill("preview-password-123");
  await passwordDialog.getByLabel("Confirm new password", { exact: true }).fill("preview-password-123");
  await passwordDialog.getByRole("button", { name: "Change password", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "no password was changed" }).waitFor();

  const noWorkspace = await context.newPage();
  noWorkspace.on("console", (message) => { if (message.type() === "error") errors.push(`no-workspace console: ${message.text()}`); });
  noWorkspace.on("pageerror", (error) => errors.push(`no-workspace pageerror: ${error.message}`));
  await noWorkspace.goto(`${baseUrl}?noWorkspace=1`, { waitUntil: "networkidle" });
  await noWorkspace.getByRole("heading", { name: "Security", exact: true }).waitFor();
  assert.equal(await noWorkspace.getByRole("heading", { name: "WORKSPACE", exact: true }).count(), 0, "security page showed workspace settings without a workspace");
  assert.equal(await noWorkspace.getByRole("heading", { name: "YOUR ACCOUNT", exact: true }).count(), 1);
  await capture(noWorkspace, "security-no-workspace-1174x734");

  if (errors.length) throw new Error(`App browser errors:\n${errors.join("\n")}`);
  process.stdout.write(`Captured security preview and visual comparison artifacts in ${outputDir}.\n`);
  process.stdout.write("Passed: truthful TOTP state, current-session preservation, preview revocation, password preview, no-workspace account access, and zero app browser errors.\n");
  await noWorkspace.close();
  await page.close();
  await context.close();
} finally {
  await browser.close();
}
