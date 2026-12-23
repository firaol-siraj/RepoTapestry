import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(projectRoot, "artifacts", "workspaces");
const baseUrl = process.env.WORKSPACES_BASE_URL ?? "http://localhost:3000";
const browser = await chromium.launch({ headless: true });

async function addRepositoryFonts(page) {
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

try {
  await mkdir(outputDir, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1467, height: 917 }, deviceScaleFactor: 1 });
  for (const [name, referenceFile, previewPath] of [
    ["first-run", "workspaces-first-run.html", "/workspaces/preview/first-run"],
    ["returning", "workspaces-returning.html", "/workspaces/preview/returning"],
  ]) {
    const appPage = await context.newPage();
    const appResponse = await appPage.goto(new URL(previewPath, baseUrl).toString(), { waitUntil: "domcontentloaded" });
    if (appResponse?.status() !== 200) throw new Error(`${previewPath} returned HTTP ${appResponse?.status()}`);
    await appPage.waitForFunction(() => getComputedStyle(document.querySelector("main") ?? document.body).maxWidth === "720px");
    await appPage.screenshot({ path: path.join(outputDir, `${name}-app-1467x917.png`) });

    const referencePage = await context.newPage();
    await referencePage.route(/https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, (route) => route.abort());
    const referencePath = path.join(projectRoot, "design", "stitch", referenceFile);
    await referencePage.goto(pathToFileURL(referencePath).toString(), { waitUntil: "domcontentloaded" });
    await addRepositoryFonts(referencePage);
    await referencePage.waitForFunction(() => getComputedStyle(document.querySelector("main") ?? document.body).maxWidth === "720px");
    await referencePage.screenshot({ path: path.join(outputDir, `${name}-stitch-1467x917.png`) });
    await appPage.close();
    await referencePage.close();
  }
  await context.close();
} finally {
  await browser.close();
}

const diff = spawn(process.env.PYTHON ?? "python3", [
  path.join(projectRoot, "scripts", "workspaces-visual-diff.py"),
  outputDir,
  path.join(outputDir, "first-run-stitch-1467x917.png"),
  path.join(outputDir, "first-run-app-1467x917.png"),
  path.join(outputDir, "returning-stitch-1467x917.png"),
  path.join(outputDir, "returning-app-1467x917.png"),
], { cwd: projectRoot, stdio: "inherit" });
await new Promise((resolve, reject) => {
  diff.on("error", reject);
  diff.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`visual diff helper exited with ${code}`)));
});
