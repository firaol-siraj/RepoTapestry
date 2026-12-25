import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  aggregateModuleLayer,
  buildModuleArchitectureGraph,
  classifyFileLayer,
  classifyModuleForFilePath,
} from "../src/lib/architecture/module-classifier";
import { parseTypeScriptFiles } from "../src/lib/parsing/ts-ast-parser";
import { ServiceError } from "../src/lib/services/errors";
import { clearRepositoryAccessCache } from "../src/lib/services/repository-access-service";
import {
  getArchitectureEdgeDetailForUser,
  getArchitectureGraphForUser,
  getArchitectureModuleDetailForUser,
} from "../src/lib/services/architecture-service";
import type { GitHubClient } from "../src/lib/integrations/github-client";

function collectTsFiles(dir: string, base: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated" || entry.name === "node_modules") continue;
      out.push(...collectTsFiles(full, base));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(path.relative(base, full).replace(/\\/g, "/"));
    }
  }
  return out;
}

describe("architecture module & layer classifier", () => {
  it("excludes external MODULE nodes, respects path > import precedence, and requires >= 60% agreement", () => {
    assert.equal(classifyFileLayer("src/lib/indexing/snapshot-store.ts", ["@prisma/client"]), "Data");
    assert.equal(classifyFileLayer("src/lib/indexing/snapshot-store.ts", []), "Unassigned");
    assert.equal(classifyFileLayer("src/app/api/search/route.ts", ["react"]), "API");
    assert.equal(classifyFileLayer("src/components/search/code-search.tsx", ["react"]), "UI");
    assert.equal(classifyFileLayer("src/lib/services/workspace-service.ts", []), "Service");

    assert.equal(aggregateModuleLayer(["UI", "UI", "UI", "Service"]), "UI"); // 75%
    assert.equal(aggregateModuleLayer(["UI", "UI", "Service", "Data"]), "Unassigned"); // 50%

    const graph = buildModuleArchitectureGraph(
      [
        {
          externalKey: "src/billing/invoice.ts",
          kind: "FILE",
          name: "invoice.ts",
          qualifiedName: "src/billing/invoice.ts",
          filePath: "src/billing/invoice.ts",
          language: "typescript",
          startLine: 1,
          endLine: 10,
          startColumn: 1,
          endColumn: 1,
          signature: null,
          contentHash: "h1",
          metadata: null,
        },
        {
          externalKey: "src/services/ledger.ts",
          kind: "FILE",
          name: "ledger.ts",
          qualifiedName: "src/services/ledger.ts",
          filePath: "src/services/ledger.ts",
          language: "typescript",
          startLine: 1,
          endLine: 10,
          startColumn: 1,
          endColumn: 1,
          signature: null,
          contentHash: "h2",
          metadata: null,
        },
        {
          externalKey: "mod:react",
          kind: "MODULE",
          name: "react",
          qualifiedName: "react",
          filePath: "react",
          language: "typescript",
          startLine: null,
          endLine: null,
          startColumn: null,
          endColumn: null,
          signature: null,
          contentHash: null,
          metadata: { external: true, specifier: "react" },
        },
      ],
      [
        {
          sourceExternalKey: "src/billing/invoice.ts",
          targetExternalKey: "src/services/ledger.ts",
          type: "CALLS",
          metadata: { confidence: "verified", sourceFilePath: "src/billing/invoice.ts", sourceLine: 8 },
        },
        {
          sourceExternalKey: "src/billing/invoice.ts",
          targetExternalKey: "src/services/ledger.ts",
          type: "REFERENCES",
          metadata: { confidence: "inferred", sourceFilePath: "src/billing/invoice.ts", sourceLine: 9 },
        },
        {
          sourceExternalKey: "src/billing/invoice.ts",
          targetExternalKey: "mod:react",
          type: "IMPORTS",
          metadata: { external: true, specifier: "react" },
        },
      ],
    );

    // External MODULE node excluded
    assert.equal(graph.nodes.length, 2);
    assert.equal(graph.edges.length, 1);
    // Verified if at least one underlying edge is verified; count reflects both
    assert.equal(graph.edges[0]?.confidence, "verified");
    assert.equal(graph.edges[0]?.count, 2);
  });

  it("classifies RepoTapestry's own src/ structure deterministically", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const files = collectTsFiles(path.join(repoRoot, "src"), repoRoot);
    const byModule = new Map<string, { files: number; layers: ReturnType<typeof classifyFileLayer>[] }>();

    for (const file of files) {
      const mod = classifyModuleForFilePath(file);
      const entry = byModule.get(mod.moduleId) ?? { files: 0, layers: [] };
      entry.files += 1;
      entry.layers.push(classifyFileLayer(file, []));
      byModule.set(mod.moduleId, entry);
    }

    assert.ok(byModule.has("src/app/api"));
    assert.equal(aggregateModuleLayer(byModule.get("src/app/api")!.layers), "API");
    assert.ok(byModule.has("src/lib/services"));
    assert.equal(aggregateModuleLayer(byModule.get("src/lib/services")!.layers), "Service");
    assert.ok(byModule.has("src/lib/indexing"));
    assert.equal(aggregateModuleLayer(byModule.get("src/lib/indexing")!.layers), "Unassigned");
  });

  it("records sourceFilePath and sourceLine on IMPORTS, CALLS, and REFERENCES edges in AST parser", async () => {
    const parsed = await parseTypeScriptFiles([
      {
        relativePath: "src/a.ts",
        language: "typescript",
        extension: ".ts",
        byteSize: 100,
        lineCount: 6,
        contentHash: "ha",
        content: [
          "import { helper } from './b';",
          "export interface Item { id: string; }",
          "export function run(x: Item) {",
          "  return helper();",
          "}",
        ].join("\n"),
      },
      {
        relativePath: "src/b.ts",
        language: "typescript",
        extension: ".ts",
        byteSize: 50,
        lineCount: 1,
        contentHash: "hb",
        content: "export function helper() { return 1; }",
      },
    ]);

    const imp = parsed.edges.find((e) => e.type === "IMPORTS");
    assert.equal(imp?.metadata?.sourceLine, 1);
    assert.equal(imp?.metadata?.sourceFilePath, "src/a.ts");

    const call = parsed.edges.find((e) => e.type === "CALLS");
    assert.equal(call?.metadata?.sourceLine, 4);
    assert.equal(call?.metadata?.sourceFilePath, "src/a.ts");

    const ref = parsed.edges.find((e) => e.type === "REFERENCES");
    assert.equal(ref?.metadata?.sourceLine, 3);
    assert.equal(ref?.metadata?.sourceFilePath, "src/a.ts");
  });

  it("enforces per-user GitHub authorization on architecture endpoints and handles missing snippets honestly", async () => {
    clearRepositoryAccessCache();
    const now = new Date();
    const mockDb = {
      workspaceMember: {
        findUnique: async () => ({ id: "m1", workspaceId: "ws_1", userId: "user_b", role: "MEMBER" }),
      },
      repository: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          if (where.id === "repo_secret") {
            return {
              id: "repo_secret",
              workspaceId: "ws_1",
              owner: "acme",
              name: "secret",
              fullName: "acme/secret",
              defaultBranch: "main",
              indexingStatus: "READY",
              currentRevisionId: "rev_1",
              lastIndexedAt: now,
              contentIndexedAt: null,
              currentRevision: { id: "rev_1", commitSha: "abc1234", branch: "main", indexingStatus: "READY", indexedAt: now },
            };
          }
          return {
            id: "repo_ok",
            workspaceId: "ws_1",
            owner: "acme",
            name: "ok",
            fullName: "acme/ok",
            defaultBranch: "main",
            indexingStatus: "READY",
            currentRevisionId: "rev_2",
            lastIndexedAt: now,
            contentIndexedAt: null,
            currentRevision: { id: "rev_2", commitSha: "def5678", branch: "main", indexingStatus: "READY", indexedAt: now },
          };
        },
      },
      repositoryRevision: {
        findUnique: async () => ({ id: "rev_2", commitSha: "def5678", branch: "main", indexingStatus: "READY", indexedAt: now }),
      },
      graphSnapshot: {
        findUnique: async () => ({
          metadata: {
            moduleGraph: {
              nodes: [
                { id: "src/api", name: "api", layer: "API", bandLayer: "API", fileCount: 2, path: "src/api" },
                { id: "src/services", name: "services", layer: "Service", bandLayer: "Service", fileCount: 3, path: "src/services" },
              ],
              edges: [
                { id: "edge_1", from: "src/api", to: "src/services", type: "CALLS", confidence: "verified", count: 2 },
              ],
              edgeEvidence: {
                edge_1: [{ path: "src/api/route.ts", line: null }],
              },
            },
          },
        }),
      },
    } as never;

    const githubClient: GitHubClient = {
      listAccessibleRepositories: async () => { throw new Error("unused"); },
      getRepositoryById: async () => { throw new Error("unused"); },
      getRepositoryByFullName: async (_token, owner, name) => {
        if (name === "secret") throw new ServiceError("NOT_FOUND", 404, "Not found");
        return {
          externalId: "2",
          owner,
          name,
          fullName: `${owner}/${name}`,
          description: null,
          visibility: "PRIVATE",
          defaultBranch: "main",
          url: `https://github.com/${owner}/${name}`,
        };
      },
    };

    const deps = { db: mockDb, getAccessToken: async () => "token_b", githubClient, skipCache: true };

    await assert.rejects(
      () => getArchitectureGraphForUser("user_b", "repo_secret", {}, deps),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 404,
    );

    const graph = await getArchitectureGraphForUser("user_b", "repo_ok", {}, deps);
    assert.equal(graph.nodes.length, 2);
    assert.equal(graph.edges.length, 1);

    const modDetail = await getArchitectureModuleDetailForUser("user_b", "repo_ok", "src/api", undefined, deps);
    assert.equal(modDetail.evidence.snippet.length, 0);
    assert.equal(modDetail.evidence.unavailableReason, "Evidence location unavailable. Re-index to see source evidence.");

    const edgeDetail = await getArchitectureEdgeDetailForUser("user_b", "repo_ok", "edge_1", undefined, deps);
    assert.equal(edgeDetail.evidence[0]?.unavailableReason, "Evidence location unavailable. Re-index to see source evidence.");
  });

  it("handles a large synthetic graph (300 modules, 900 edges) within 250ms", () => {
    const nodes = Array.from({ length: 300 }, (_, i) => ({
      externalKey: `src/mod${i}/index.ts`,
      kind: "FILE" as const,
      name: "index.ts",
      qualifiedName: `src/mod${i}/index.ts`,
      filePath: `src/mod${i}/index.ts`,
      language: "typescript",
      startLine: 1,
      endLine: 10,
      startColumn: 1,
      endColumn: 1,
      signature: null,
      contentHash: `h${i}`,
      metadata: null,
    }));
    const edges = Array.from({ length: 900 }, (_, i) => ({
      sourceExternalKey: `src/mod${i % 300}/index.ts`,
      targetExternalKey: `src/mod${(i * 7 + 1) % 300}/index.ts`,
      type: "IMPORTS" as const,
      metadata: { confidence: "verified", sourceFilePath: `src/mod${i % 300}/index.ts`, sourceLine: 1 },
    }));

    const start = Date.now();
    const result = buildModuleArchitectureGraph(nodes, edges);
    const elapsed = Date.now() - start;

    assert.equal(result.nodes.length, 300);
    assert.ok(elapsed < 250, `Expected <250ms, took ${elapsed}ms`);
  });
});
