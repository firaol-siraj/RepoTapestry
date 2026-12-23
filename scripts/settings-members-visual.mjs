import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { chromium } from "playwright";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.join(root, "artifacts", "settings-members");
const baseUrl = process.env.SETTINGS_MEMBERS_PREVIEW_URL ?? "http://127.0.0.1:3102/dashboard/settings/preview/members";
const sizes = [
  { label: "1174x734", viewport: { width: 1468, height: 918 }, deviceScaleFactor: 0.8, scale: "device" },
  { label: "1440x900", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, scale: "css" },
  { label: "1920x938", viewport: { width: 1920, height: 938 }, deviceScaleFactor: 1, scale: "css" },
];

await fs.mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const errors = [];

async function screenshotAndCompare(page, targetFile, referenceFile, outputBase) {
  await page.screenshot({ path: targetFile, scale: "device", caret: "initial" });
  const reference = sharp(referenceFile).extract({ left: 9, top: 14, width: 1174, height: 734 }).removeAlpha();
  const target = sharp(targetFile).removeAlpha();
  const [refRaw, targetRaw] = await Promise.all([
    reference.raw().toBuffer({ resolveWithObject: true }),
    target.raw().toBuffer({ resolveWithObject: true }),
  ]);
  if (refRaw.info.width !== 1174 || refRaw.info.height !== 734 || targetRaw.info.width !== 1174 || targetRaw.info.height !== 734) {
    throw new Error(`Reference comparison size mismatch: ${refRaw.info.width}x${refRaw.info.height} vs ${targetRaw.info.width}x${targetRaw.info.height}`);
  }
  const diff = Buffer.alloc(refRaw.data.length);
  let total = 0;
  for (let index = 0; index < refRaw.data.length; index += 1) {
    const delta = Math.abs(refRaw.data[index] - targetRaw.data[index]);
    total += delta;
    diff[index] = Math.min(255, delta * 3);
  }
  const mean = total / refRaw.data.length;
  await sharp(diff, { raw: { width: 1174, height: 734, channels: 3 } }).png().toFile(`${outputBase}-pixel-diff.png`);
  const refPng = await reference.png().toBuffer();
  const targetPng = await target.png().toBuffer();
  await sharp({ create: { width: 2348, height: 734, channels: 3, background: "#ffffff" } })
    .composite([{ input: refPng, left: 0, top: 0 }, { input: targetPng, left: 1174, top: 0 }])
    .png()
    .toFile(`${outputBase}-side-by-side.png`);
  return mean;
}

try {
  for (const size of sizes) {
    const context = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: size.deviceScaleFactor });
    const page = await context.newPage();
    page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const active = page.locator('nav[aria-label="Settings"] a[aria-current="page"]');
    if (await active.getAttribute("href") !== "/dashboard/settings/preview/members") throw new Error("Members preview navigation escaped the fixture route.");
    if (size.label === "1174x734") {
      const top = await screenshotAndCompare(page, path.join(outputDir, "members-top-1174x734.png"), path.join(root, "design/stitch/settings-members-01-top.png"), path.join(outputDir, "members-top"));
      await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 360; });
      await page.waitForTimeout(150);
      const scrolled = await screenshotAndCompare(page, path.join(outputDir, "members-scrolled-1174x734.png"), path.join(root, "design/stitch/settings-members-02-scrolled.png"), path.join(outputDir, "members-scrolled"));
      await page.locator(".settings-scroll").evaluate((element) => { element.scrollTop = 0; });
      await page.getByRole("tab", { name: "Invitations (2)" }).click();
      await page.locator("#settings-members-directory-invitations-panel").waitFor();
      await page.getByText("Email is not configured. Share the invite link manually.").waitFor();
      await page.screenshot({ path: path.join(outputDir, "members-invitations-1174x734.png"), scale: "device", caret: "initial" });
      await page.getByRole("button", { name: "Invite member" }).click();
      const invite = page.getByRole("dialog", { name: "Invite member" });
      await invite.waitFor();
      await invite.getByLabel("Email address").fill("new.member@acme.dev");
      await invite.getByRole("button", { name: "Send invite" }).click();
      await invite.getByRole("button", { name: "Copy invite link" }).waitFor();
      await page.screenshot({ path: path.join(outputDir, "members-invite-modal-1174x734.png"), scale: "device", caret: "initial" });
      await invite.getByRole("button", { name: "Cancel" }).click();

      await page.goto(`${baseUrl}?role=MEMBER`, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      if (await page.getByRole("button", { name: "Invite member" }).count()) throw new Error("Member preview can see invitation actions.");
      if (await page.getByText("maya@acme.dev").count()) throw new Error("Member preview exposes a member email.");
      await page.screenshot({ path: path.join(outputDir, "members-member-view-1174x734.png"), scale: "device", caret: "initial" });

      await page.goto(baseUrl, { waitUntil: "networkidle" });
      await page.getByLabel("Role for Devon Brooks").selectOption("MEMBER");
      const demotion = page.getByRole("dialog", { name: "Change admin role?" });
      await demotion.waitFor();
      await page.screenshot({ path: path.join(outputDir, "members-demotion-modal-1174x734.png"), scale: "device", caret: "initial" });
      await demotion.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Transfer ownership" }).click();
      const transfer = page.getByRole("dialog", { name: "Transfer ownership" });
      await transfer.waitFor();
      const submit = transfer.getByRole("button", { name: "Transfer ownership", exact: true });
      if (!(await submit.isDisabled())) throw new Error("Ownership transfer was enabled before typed slug confirmation.");
      await transfer.getByLabel("New owner").selectOption({ label: "Devon Brooks (Admin)" });
      await transfer.getByLabel(/Type/).fill("acme-eng");
      if (await submit.isDisabled()) throw new Error("Ownership transfer remained disabled after exact workspace slug.");
      await page.screenshot({ path: path.join(outputDir, "members-transfer-modal-1174x734.png"), scale: "device", caret: "initial" });
      await transfer.getByRole("button", { name: "Cancel" }).click();
      process.stdout.write(`1174x734 reference mean absolute RGB diff: top ${top.toFixed(2)}, scrolled ${scrolled.toFixed(2)}\n`);
    } else {
      await page.screenshot({ path: path.join(outputDir, `members-top-${size.label}.png`), scale: size.scale, caret: "initial" });
    }
    await page.close();
    await context.close();
  }
  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  process.stdout.write(`Captured 9 screenshots and top/scrolled comparison artifacts in ${path.relative(root, outputDir)}.\n`);
  process.stdout.write("Passed: fixture route, invite modal, member email privacy, role demotion modal, typed-slug ownership transfer, and zero console/page errors.\n");
} finally {
  await browser.close();
}
