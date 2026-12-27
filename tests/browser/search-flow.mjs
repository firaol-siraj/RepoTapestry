import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";

// tsx depends on esbuild. Resolve it from that package for the test bundle.
const require = createRequire(import.meta.url);
const tsxRequire = createRequire(require.resolve("tsx/package.json"));
const { build } = tsxRequire("esbuild");
const root = fileURLToPath(new URL("../../", import.meta.url));
let browser;
let bundle;

const groups = Array.from({ length: 5 }, (_, i) => ({
  repositoryId: "repo-1", workspaceId: "ws-1", repo: "owner/project", branch: "main",
  path: `src/file-${i}.ts`, language: "TypeScript", commit: null, indexedAt: null,
  stale: null, matchCount: i < 2 ? 9 : 8,
  matches: Array.from({ length: i < 2 ? 9 : 8 }, (_, n) => ({
    line: n + 1, isDefinition: n === 0, snippet: "function getUserSnippets() {}",
    ranges: [[9, 24]],
  })),
}));
const response = {
  query: "getUserSnippets", tookMs: 12, totalMatches: 42, totalFiles: 5,
  truncated: false, partial: { repos: [] }, groups, nextCursor: null,
};
const empty = { ...response, totalMatches: 0, totalFiles: 0, groups: [] };
const graph = {
  repositoryId: "repo-1", workspaceId: "ws-1", repo: "owner/project", ref: "main",
  commit: null, indexedAt: null, indexingStatus: "READY", contentIndexed: true,
  stale: null, depth: "symbols", layers: ["UI", "API", "Service", "Data"],
  nodes: ["UI", "API", "Service", "Data", "Unassigned"].map((layer, i) => ({
    id: `node-${i}`, name: "getUserSnippets", layer,
    bandLayer: layer === "Unassigned" ? "Data" : layer,
    path: `src/file-${i}.ts`, fileCount: 1, kind: "FUNCTION",
  })), edges: [], totals: { nodes: 5, edges: 0 }, truncated: false,
};

before(async () => {
  const result = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { CodeSearchDashboard } from "./src/components/search/code-search-dashboard";
        import { ArchitectureDashboard } from "./src/components/architecture/architecture-dashboard";
        const common = { user: { name: "Test", email: "test@example.com" },
          workspaces: [], workspaceName: "test", workspaceId: "ws-1", fontClassName: "" };
        const facets = { repositories: [{ id: "repo-1", fullName: "owner/project",
          defaultBranch: "main", indexingStatus: "READY", contentIndexed: true }],
          languages: ["TypeScript"], branches: ["main"] };
        createRoot(document.getElementById("root")).render(
          <React.StrictMode>{location.pathname === "/architecture"
            ? <ArchitectureDashboard {...common} useFixture={false} repositories={[]}
                initialGraph={${JSON.stringify(graph)}} />
            : <CodeSearchDashboard {...common}
                initialQuery={new URLSearchParams(location.search).get("q") ?? "getUserSnippets"}
                initialScope={new URLSearchParams(location.search).get("scope") ?? "all"}
                initialRepos={new URLSearchParams(location.search).getAll("repo")}
                initialBranches={new URLSearchParams(location.search).getAll("branch")}
                initialFile={new URLSearchParams(location.search).get("file") ?? ""}
                initialFileRepo={new URLSearchParams(location.search).get("repo") ?? ""}
                initialLine={Number(new URLSearchParams(location.search).get("line") ?? 1)}
                initialFacets={facets} />
          }</React.StrictMode>);
      `,
      loader: "tsx",
    },
    bundle: true, write: false, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [{
      name: "next-test-adapters",
      setup(build) {
        build.onResolve({ filter: /^next\/(link|navigation)$/ }, (args) => ({
          path: args.path, namespace: "next-test",
        }));
        build.onLoad({ filter: /.*/, namespace: "next-test" }, (args) => ({
          contents: args.path === "next/link"
            ? 'import React from "react"; export default function Link(props) { return React.createElement("a", props); }'
            : 'export function useRouter() { return { push() {}, refresh() {} }; }',
          resolveDir: root,
        }));
      },
    }],
  });
  bundle = result.outputFiles[0].text;
  browser = await chromium.launch({ headless: true });
});

after(async () => { await browser?.close(); });

async function openPage(path, handler) {
  const page = await browser.newPage();
  await page.route("http://search.test/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/search") return handler(route, url);
    if (url.pathname === "/api/files/preview") {
      const file = url.searchParams.get("path");
      const line = Number(url.searchParams.get("line"));
      return route.fulfill({ json: {
        repositoryId: "repo-1", repo: "owner/project", path: file, branch: "main",
        commit: null, language: "TypeScript", totalLines: 20, startLine: 1, endLine: 20,
        lines: [{ n: line, text: "function getUserSnippets() {}" }], matchedLines: [line],
        symbols: [],
      } });
    }
    return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
  });
  await page.goto(`http://search.test${path}`);
  await page.addScriptTag({ content: bundle });
  return page;
}

describe("search UI in React Strict Mode", () => {
  it("renders results, highlights, selects a line and opens its preview", async () => {
    const page = await openPage("/search", (route) => route.fulfill({ json: response }));
    try {
      await page.getByText("42 matches across 5 files", { exact: false }).waitFor();
      assert.equal(await page.getByRole("option").count(), 42);
      assert.ok(await page.locator(".code-match-highlight").count());
      await page.getByRole("option").nth(10).click();
      await page.getByRole("region", { name: "File preview" }).getByText("src/file-1.ts").waitFor();
      assert.match(await page.getByRole("link", { name: "Open file" }).getAttribute("href"), /file-1\.ts#L2$/);
    } finally { await page.close(); }
  });

  it("clears stale results, handles empty and error responses, and sends filters", async () => {
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    const requests = [];
    const page = await openPage("/search", async (route, url) => {
      requests.push(url);
      const q = url.searchParams.get("q");
      if (q === "slow") {
        await delayed;
        try { await route.fulfill({ json: response }); } catch { /* aborted */ }
      } else if (q === "missing") {
        await route.fulfill({ json: empty });
      } else if (q === "error") {
        await route.fulfill({ status: 500, json: { error: { message: "Search unavailable" } } });
      } else if (q === "expired") {
        await route.fulfill({ status: 401, json: { error: { message: "Authentication required." } } });
      } else await route.fulfill({ json: response });
    });
    try {
      await page.getByText("42 matches across 5 files", { exact: false }).waitFor();
      const input = page.locator("#code-search-input");
      await input.fill("slow");
      await page.waitForTimeout(250);
      assert.equal(await page.getByRole("option").count(), 0);
      await input.fill("missing");
      await page.getByText("No matches for", { exact: false }).waitFor();
      release();
      await page.waitForTimeout(100);
      assert.equal(await page.getByRole("option").count(), 0);
      await input.fill("error");
      await page.getByRole("alert").getByText("Search unavailable").waitFor();
      assert.equal(await page.getByText("No matches for", { exact: false }).count(), 0);
      await input.fill("expired");
      await page.getByRole("alert").getByText("Authentication required.").waitFor();
      assert.equal(await page.getByRole("link", { name: "Reconnect GitHub" }).count(), 0);
      await page.getByRole("button", { name: "Repository", exact: true }).click();
      await page.getByRole("dialog", { name: "Filter by Repository" })
        .getByRole("button", { name: "owner/project" }).click();
      await page.waitForTimeout(250);
      assert.ok(requests.some((url) => url.searchParams.get("repo") === "owner/project"));
    } finally { release(); await page.close(); }
  });

  it("searches symbols beyond the loaded architecture graph", async () => {
    const requests = [];
    const page = await openPage("/architecture", (route, url) => {
      requests.push(url);
      return route.fulfill({ json: response });
    });
    try {
      await page.getByRole("textbox", { name: "Search symbols" }).fill("getUserSnippets");
      const results = page.getByRole("region", { name: "Symbol search results" });
      await results.getByText("42 displayed symbols across 5 files").waitFor();
      assert.ok(requests.some((url) => url.searchParams.get("scope") === "symbols" &&
        url.searchParams.get("repo") === "owner/project"));
      assert.match(await results.getByRole("link").first().getAttribute("href"), /file=src%2Ffile-0.ts/);
      const category = page.getByRole("combobox", { name: "Symbol category" });
      for (const [value, count] of [["UI", 9], ["API", 9], ["Service", 8], ["Data", 8], ["Unassigned", 8]]) {
        await category.selectOption(value);
        await results.getByText(`${count} displayed symbols across 1 files`).waitFor();
      }
      await category.selectOption("all");
      await results.getByText("42 displayed symbols across 5 files").waitFor();
      await results.getByRole("button", { name: "Select in graph" }).first().click();
      await page.getByLabel("Search symbols").fill("noSuchSymbol");
      await category.selectOption("API");
      await results.getByText("No matching symbols in this category.").waitFor();
    } finally { await page.close(); }
  });

  it("initializes a copied symbol link and preserves its file and line", async () => {
    const requests = [];
    const page = await openPage("/dashboard/search?q=getUserSnippets&scope=symbols&repo=owner%2Fproject&file=src%2Ffile-1.ts&line=2&branch=main&workspace=ws-1",
      (route, url) => { requests.push(url); return route.fulfill({ json: response }); });
    try {
      await page.getByText("42 matches across 5 files", { exact: false }).waitFor();
      assert.equal(await page.locator("#code-search-input").inputValue(), "getUserSnippets");
      assert.equal(requests.length, 1);
      for (const [key, value] of Object.entries({ scope: "symbols", repo: "owner/project", branch: "main", workspace: "ws-1" })) {
        assert.equal(requests[0].searchParams.get(key), value);
      }
      await page.getByRole("link", { name: "Open file" }).waitFor();
      assert.match(await page.getByRole("link", { name: "Open file" }).getAttribute("href"), /file-1\.ts#L2$/);
      await page.reload();
      await page.addScriptTag({ content: bundle });
      await page.getByText("42 matches across 5 files", { exact: false }).waitFor();
      await page.locator("#code-search-input").fill("another");
      await page.waitForTimeout(300);
      assert.equal(requests.at(-1).searchParams.get("q"), "another");
      await page.evaluate(() => {
        history.pushState(null, "", "/dashboard/search?q=other&scope=code&repo=owner%2Fproject&workspace=ws-1");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await page.waitForTimeout(300);
      await page.goBack();
      await page.waitForTimeout(300);
      assert.equal(await page.locator("#code-search-input").inputValue(), "another");
    } finally { await page.close(); }
  });
});
