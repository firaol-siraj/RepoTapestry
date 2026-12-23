import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeParsedGraph } from "../src/lib/parsing/graph-normalizer";
import type { DiscoveredSourceFile } from "../src/lib/parsing/source-discovery-service";
import { parseTypeScriptFiles } from "../src/lib/parsing/ts-ast-parser";

function makeFile(
  relativePath: string,
  content: string,
): DiscoveredSourceFile {
  const ext = relativePath.slice(relativePath.lastIndexOf("."));
  return {
    relativePath,
    language: ext.startsWith(".js") ? "javascript" : "typescript",
    extension: ext,
    byteSize: Buffer.byteLength(content),
    lineCount: content.split(/\r?\n/).length,
    contentHash: "hash-" + relativePath,
    content,
  };
}

describe("ts-ast-parser & graph-normalizer", () => {
  it("extracts declarations, imports, positions, stable keys, and relationships", () => {
    const files: DiscoveredSourceFile[] = [
      makeFile(
        "src/types.ts",
        [
          "export interface Runner {",
          "  run(input: string): number;",
          "}",
          "export type RunId = string;",
          "export enum RunMode {",
          '  FAST = "FAST",',
          "}",
        ].join("\n"),
      ),
      makeFile(
        "src/base.ts",
        [
          "export class BaseService {",
          "  protected helper(): number {",
          "    return 42;",
          "  }",
          "}",
        ].join("\n"),
      ),
      makeFile(
        "src/service.ts",
        [
          'import { z } from "zod";',
          'import { BaseService } from "./base";',
          'import type { Runner, RunId } from "./types";',
          "",
          "export const VERSION = 1;",
          "export let mutableCount = 0;",
          "",
          "export namespace Internal {",
          "  export function formatId(id: RunId): string {",
          "    return id.trim();",
          "  }",
          "}",
          "",
          "export function computeScore(x: number): number {",
          "  return x * 2;",
          "}",
          "",
          "export class AppService extends BaseService implements Runner {",
          "  readonly label: string = 'app';",
          "  run(input: string): number {",
          "    const base = this.helper();",
          "    return computeScore(base + input.length);",
          "  }",
          "}",
        ].join("\n"),
      ),
    ];

    const parsed = parseTypeScriptFiles(files);
    assert.equal(parsed.diagnostics.length, 0);

    const graph = normalizeParsedGraph(parsed.nodes, parsed.edges);
    const nodeKeys = new Set(graph.nodes.map((n) => n.externalKey));

    // Declarations
    assert.ok(nodeKeys.has("src/types.ts"));
    assert.ok(nodeKeys.has("src/types.ts::Runner"));
    assert.ok(nodeKeys.has("src/types.ts::Runner.run"));
    assert.ok(nodeKeys.has("src/types.ts::RunId"));
    assert.ok(nodeKeys.has("src/types.ts::RunMode"));
    assert.ok(nodeKeys.has("src/service.ts::VERSION"));
    assert.ok(nodeKeys.has("src/service.ts::mutableCount"));
    assert.ok(nodeKeys.has("src/service.ts::Internal"));
    assert.ok(nodeKeys.has("src/service.ts::Internal.formatId"));
    assert.ok(nodeKeys.has("src/service.ts::computeScore"));
    assert.ok(nodeKeys.has("src/service.ts::AppService"));
    assert.ok(nodeKeys.has("src/service.ts::AppService.label"));
    assert.ok(nodeKeys.has("src/service.ts::AppService.run"));
    assert.ok(nodeKeys.has("external::zod"));

    const appServiceNode = graph.nodes.find(
      (n) => n.externalKey === "src/service.ts::AppService",
    );
    assert.equal(appServiceNode?.kind, "CLASS");
    assert.equal(appServiceNode?.startLine, 18);
    assert.equal(appServiceNode?.endLine, 24);

    const versionNode = graph.nodes.find(
      (n) => n.externalKey === "src/service.ts::VERSION",
    );
    assert.equal(versionNode?.kind, "CONSTANT");

    const mutableNode = graph.nodes.find(
      (n) => n.externalKey === "src/service.ts::mutableCount",
    );
    assert.equal(mutableNode?.kind, "VARIABLE");

    const hasEdge = (src: string, tgt: string, type: string) =>
      graph.edges.some(
        (e) =>
          e.sourceExternalKey === src &&
          e.targetExternalKey === tgt &&
          e.type === type,
      );

    // CONTAINS
    assert.ok(
      hasEdge("src/service.ts", "src/service.ts::AppService", "CONTAINS"),
    );
    assert.ok(
      hasEdge(
        "src/service.ts::AppService",
        "src/service.ts::AppService.run",
        "CONTAINS",
      ),
    );
    assert.ok(
      hasEdge(
        "src/service.ts::Internal",
        "src/service.ts::Internal.formatId",
        "CONTAINS",
      ),
    );

    // IMPORTS
    assert.ok(hasEdge("src/service.ts", "external::zod", "IMPORTS"));
    assert.ok(hasEdge("src/service.ts", "src/base.ts", "IMPORTS"));
    assert.ok(hasEdge("src/service.ts", "src/types.ts", "IMPORTS"));

    // EXTENDS & IMPLEMENTS
    assert.ok(
      hasEdge(
        "src/service.ts::AppService",
        "src/base.ts::BaseService",
        "EXTENDS",
      ),
    );
    assert.ok(
      hasEdge(
        "src/service.ts::AppService",
        "src/types.ts::Runner",
        "IMPLEMENTS",
      ),
    );

    // CALLS (same-file function call)
    assert.ok(
      hasEdge(
        "src/service.ts::AppService.run",
        "src/service.ts::computeScore",
        "CALLS",
      ),
    );

    // REFERENCES
    assert.ok(
      hasEdge(
        "src/service.ts::Internal.formatId",
        "src/types.ts::RunId",
        "REFERENCES",
      ),
    );
  });

  it("handles syntax-error files gracefully without crashing valid files", () => {
    const files: DiscoveredSourceFile[] = [
      makeFile("src/broken.ts", "export class { broken === ???"),
      makeFile("src/ok.ts", "export function ok(): number { return 1; }"),
    ];

    const parsed = parseTypeScriptFiles(files);
    assert.ok(parsed.diagnostics.length > 0);
    assert.ok(parsed.diagnostics.some((d) => d.filePath === "src/broken.ts"));
    assert.ok(
      parsed.nodes.some((n) => n.externalKey === "src/ok.ts::ok"),
    );
  });

  it("deduplicates nodes and edges and drops dangling edges in normalizeParsedGraph", () => {
    const normalized = normalizeParsedGraph(
      [
        {
          externalKey: "a.ts",
          kind: "FILE",
          name: "a.ts",
          qualifiedName: "a.ts",
          filePath: "a.ts",
          language: "typescript",
          startLine: 1,
          endLine: 1,
          startColumn: 1,
          endColumn: 1,
          signature: null,
          contentHash: "h1",
          metadata: null,
        },
        {
          externalKey: "a.ts",
          kind: "FILE",
          name: "a.ts",
          qualifiedName: "a.ts",
          filePath: "a.ts",
          language: "typescript",
          startLine: 1,
          endLine: 1,
          startColumn: 1,
          endColumn: 1,
          signature: null,
          contentHash: "h1",
          metadata: null,
        },
      ],
      [
        {
          sourceExternalKey: "a.ts",
          targetExternalKey: "a.ts",
          type: "REFERENCES",
          metadata: null,
        },
        {
          sourceExternalKey: "a.ts",
          targetExternalKey: "a.ts",
          type: "REFERENCES",
          metadata: null,
        },
        {
          sourceExternalKey: "a.ts",
          targetExternalKey: "missing.ts",
          type: "IMPORTS",
          metadata: null,
        },
      ],
    );

    assert.equal(normalized.stats.nodeCount, 1);
    assert.equal(normalized.stats.deduplicatedNodeCount, 1);
    assert.equal(normalized.stats.edgeCount, 1);
    assert.equal(normalized.stats.deduplicatedEdgeCount, 1);
    assert.equal(normalized.stats.droppedDanglingEdgeCount, 1);
  });
});
