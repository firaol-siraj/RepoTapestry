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
  it("extracts declarations, imports, positions, stable keys, and relationships", async () => {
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

    const parsed = await parseTypeScriptFiles(files);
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

  it("handles syntax-error files gracefully without crashing valid files", async () => {
    const files: DiscoveredSourceFile[] = [
      makeFile("src/broken.ts", "export class { broken === ???"),
      makeFile("src/ok.ts", "export function ok(): number { return 1; }"),
    ];

    const parsed = await parseTypeScriptFiles(files);
    assert.ok(parsed.diagnostics.length > 0);
    assert.ok(parsed.diagnostics.some((d) => d.filePath === "src/broken.ts"));
    assert.ok(
      parsed.nodes.some((n) => n.externalKey === "src/ok.ts::ok"),
    );
  });

  it("resolves local exports, defaults, barrels, namespace exports, and static calls", async () => {
    const files = [
      makeFile("src/impl.ts", [
        "export const version = 1;",
        "export function run(input: string): number { return input.length; }",
        "export default function main() { return run('x'); }",
      ].join("\n")),
      makeFile("src/barrel.ts", [
        "export { run as execute } from './impl';",
        "export * from './impl';",
        "export * as impl from './impl';",
      ].join("\n")),
      makeFile("src/app.ts", [
        "import { execute, impl } from './barrel';",
        "export function invoke() { execute('x'); impl.run('y'); }",
      ].join("\n")),
    ];
    const parsed = await parseTypeScriptFiles(files);
    const graph = normalizeParsedGraph(parsed.nodes, parsed.edges);
    const hasEdge = (source: string, target: string, type: string) => graph.edges.some((edge) =>
      edge.sourceExternalKey === source && edge.targetExternalKey === target && edge.type === type,
    );
    assert.ok(hasEdge("src/barrel.ts", "src/impl.ts::run", "EXPORTS"));
    assert.ok(hasEdge("src/barrel.ts", "src/impl.ts::version", "EXPORTS"));
    assert.ok(hasEdge("src/barrel.ts", "src/impl.ts", "EXPORTS"));
    assert.ok(hasEdge("src/app.ts::invoke", "src/impl.ts::run", "CALLS"));
    assert.ok(hasEdge("src/app.ts", "src/barrel.ts", "IMPORTS"));
    assert.ok(graph.nodes.some((node) => node.externalKey === "src/impl.ts::main" && node.metadata?.defaultExport === true));
  });

  it("resolves CommonJS require, object methods, constructors, inheritance, and nested declarations", async () => {
    const files = [
      makeFile("src/legacy.js", "function legacy() { return 1; }\nexports.legacy = legacy;"),
      makeFile("src/app.ts", [
        "const legacy = require('./legacy');",
        "const service = { run() { return legacy.legacy(); }, nested: { ping() { return 1; } } };",
        "class Base { constructor() {} base() { return 1; } }",
        "class Child extends Base { call() { super.base(); this.helper(); return nested(); } helper() { return 2; } }",
        "function outer() { function nested() { return 3; } return nested(); }",
        "new Child(); service.run(); service.nested.ping();",
      ].join("\n")),
    ];
    const parsed = await parseTypeScriptFiles(files);
    const graph = normalizeParsedGraph(parsed.nodes, parsed.edges);
    const hasEdge = (source: string, target: string, type: string) => graph.edges.some((edge) =>
      edge.sourceExternalKey === source && edge.targetExternalKey === target && edge.type === type,
    );
    assert.ok(graph.edges.some((edge) => edge.type === "IMPORTS" && edge.sourceExternalKey === "src/app.ts" && edge.metadata?.commonJs === true));
    assert.ok(graph.nodes.some((node) => node.externalKey === "src/app.ts::Child.constructor"));
    assert.ok(hasEdge("src/app.ts::Child.call", "src/app.ts::Base.base", "CALLS"));
    assert.ok(hasEdge("src/app.ts::Child.call", "src/app.ts::Child.helper", "CALLS"));
    assert.ok(hasEdge("src/app.ts::outer", "src/app.ts::outer.nested", "CALLS"));
    assert.ok(graph.nodes.some((node) => node.externalKey === "src/app.ts::service.run"));
    assert.ok(graph.nodes.some((node) => node.externalKey === "src/app.ts::service.nested.ping"));
    assert.ok(hasEdge("src/app.ts", "src/app.ts::service.run", "CALLS"));
    assert.ok(hasEdge("src/app.ts", "src/app.ts::service.nested.ping", "CALLS"));
    assert.ok(hasEdge("src/app.ts", "src/app.ts::Child.constructor", "CALLS"));
  });

  it("records callback arguments only when the value resolves to an implemented callable", async () => {
    const parsed = await parseTypeScriptFiles([makeFile("src/callbacks.ts", [
      "function handler() {}",
      "function accept(callback: () => void) { callback(); }",
      "export function start() { accept(handler); }",
      "const value = 1;",
      "export function passValue() { accept(value); }",
    ].join("\n"))]);
    const callbackEdges = parsed.edges.filter((edge) => edge.metadata?.callbackArgument === true);
    assert.equal(callbackEdges.length, 1);
    assert.equal(callbackEdges[0]?.sourceExternalKey, "src/callbacks.ts::start");
    assert.equal(callbackEdges[0]?.targetExternalKey, "src/callbacks.ts::handler");
  });

  it("resolves deterministic path aliases and leaves ambiguous imports unresolved", async () => {
    const files = [
      makeFile("src/lib/one.ts", "export function one() {}"),
      makeFile("src/lib/two.ts", "export function two() {}"),
      makeFile("src/app.ts", "import { one } from '@/lib/one'; export function run() { one(); }"),
    ];
    const parsed = await parseTypeScriptFiles(files, { baseUrl: ".", pathAliases: { "@/*": ["src/*"] } });
    assert.ok(parsed.edges.some((edge) => edge.type === "CALLS" && edge.targetExternalKey === "src/lib/one.ts::one"));
    const ambiguous = await parseTypeScriptFiles([
      makeFile("src/a/target.ts", "export function hit() {}"),
      makeFile("src/a/target.js", "export function hit() {}"),
      makeFile("src/main.ts", "import { hit } from './a/target.js'; export function run() { hit(); }"),
    ]);
    assert.equal(ambiguous.edges.some((edge) => edge.type === "CALLS" && edge.targetExternalKey.includes("target")), false);
  });

  it("produces input-order independent graph output with collision-safe identities", async () => {
    const files = [
      makeFile("src/z.ts", "export function z() {} export function same(x: string): string; export function same(x: any) { return x; }"),
      makeFile("src/a.ts", "export const a = () => 1;"),
    ];
    const parsedFirst = await parseTypeScriptFiles(files);
    const first = normalizeParsedGraph(parsedFirst.nodes, parsedFirst.edges);
    const parsedSecond = await parseTypeScriptFiles([...files].reverse());
    const second = normalizeParsedGraph(parsedSecond.nodes, parsedSecond.edges);
    assert.deepEqual(first, second);
    const sameDeclarations = second.nodes.filter((node) => node.filePath === "src/z.ts" && node.name === "same");
    assert.equal(sameDeclarations.length, 2);
    assert.equal(new Set(sameDeclarations.map((node) => node.externalKey)).size, 2);
  });

  it("bounds AST work and responds to cancellation", async () => {
    const large = makeFile("src/large.ts", Array.from({ length: 1_200 }, (_, index) =>
      "export function f" + index + "() { return " + index + "; }",
    ).join("\n"));
    const skipped = await parseTypeScriptFiles([large, makeFile("src/good.ts", "export function good() {}")], { maxAstNodesPerFile: 10 });
    assert.ok(skipped.diagnostics.some((diagnostic) => diagnostic.filePath === "src/large.ts" && diagnostic.message.includes("AST node safety limit")));
    assert.ok(skipped.nodes.some((node) => node.externalKey === "src/good.ts::good"));
    await assert.rejects(
      () => parseTypeScriptFiles([large], { maxAstNodesPerFile: 100_000, maxTotalAstNodes: 10 }),
      /total AST node safety limit/,
    );
    const controller = new AbortController();
    const pending = parseTypeScriptFiles([large], { signal: controller.signal });
    setTimeout(() => controller.abort(), 0);
    await assert.rejects(pending, /cancelled/);
  });

  it("captures bounded signature and language/module metadata", async () => {
    const parsed = await parseTypeScriptFiles([makeFile("src/api.ts", "export async function load(id: string, options?: { deep: boolean }): Promise<number> { return 1; }")]);
    const file = parsed.nodes.find((node) => node.kind === "FILE");
    const fn = parsed.nodes.find((node) => node.name === "load");
    assert.equal(file?.metadata?.moduleFormat, "esm");
    assert.equal(fn?.language, "typescript");
    assert.equal(fn?.startLine, 1);
    assert.equal(fn?.metadata?.exported, true);
    assert.equal((fn?.metadata?.parameters as Array<{ name: string }>)[0]?.name, "id");
    assert.equal(fn?.metadata?.returnType, "Promise<number>");
    assert.ok((fn?.signature?.length ?? 0) <= 512);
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

  it("extracts CommonJS module.exports, anonymous default exports, depth limits, and bounded diagnostics", async () => {
    const parsed = await parseTypeScriptFiles([
      makeFile("src/cjs-obj.cjs", "function ping() { return 1; }\nmodule.exports = { ping, pong: () => 2 };"),
      makeFile("src/anon-fn.ts", "export default function() { return 42; }"),
      makeFile("src/anon-cls.ts", "export default class { run() { return 1; } }"),
    ]);

    assert.ok(parsed.edges.some((e) => e.type === "EXPORTS" && e.sourceExternalKey === "src/cjs-obj.cjs" && e.targetExternalKey.endsWith("::ping")));
    assert.ok(parsed.nodes.some((n) => n.filePath === "src/cjs-obj.cjs" && n.name === "pong" && n.metadata?.commonJs === true));
    assert.ok(parsed.nodes.some((n) => n.filePath === "src/anon-fn.ts" && n.kind === "FUNCTION" && n.metadata?.defaultExport === true && n.metadata?.anonymous === true));
    assert.ok(parsed.nodes.some((n) => n.filePath === "src/anon-cls.ts" && n.kind === "CLASS" && n.metadata?.defaultExport === true && n.metadata?.anonymous === true));

    // Deeply nested AST hits maxAstDepth without crashing
    const deeplyNested = makeFile(
      "src/deep.ts",
      `${"(((((((((((".repeat(8)}1${")))))))))))".repeat(8)};\nexport const after = 1;`,
    );
    const depthBounded = await parseTypeScriptFiles([deeplyNested], { maxAstDepth: 12 });
    assert.ok(depthBounded.diagnostics.some((d) => d.filePath === "src/deep.ts" && d.message.includes("AST nesting safety limit")));

    // Diagnostics are bounded to 1,000 entries while preserving omitted count
    const brokenFiles = Array.from({ length: 1_005 }, (_, i) =>
      makeFile(`src/broken-${i}.ts`, "export const = ;"),
    );
    const manyDiags = await parseTypeScriptFiles(brokenFiles);
    assert.equal(manyDiags.diagnostics.length, 1_000);
    assert.ok(manyDiags.diagnosticsOmittedCount > 0);
  });
});
