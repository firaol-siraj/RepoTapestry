import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Prisma } from "../src/generated/prisma/client";
import {
  classifyInvestigationQuestion,
  expandSourceWindowsForRange,
  extractApiRouteHints,
  isFileInScope,
  MAX_SOURCE_WINDOW_LINES,
  normalizeScopePrefix,
  rankSourceWindows,
} from "../src/lib/investigations/retrieval";
import {
  discoverRepositoryArchitecture,
  rankAmbiguousNodes,
  retrieveInvestigationSources,
  retrieveTargetedWindows,
  traceGraphExecutionPaths,
} from "../src/lib/services/investigation-retrieval-service";

interface MockNode {
  id: string;
  name: string;
  qualifiedName: string;
  kind: string;
  filePath: string;
  language?: string;
  startLine: number | null;
  endLine: number | null;
  externalKey?: string;
  startColumn?: number | null;
  endColumn?: number | null;
  signature?: string | null;
  contentHash?: string | null;
  metadata?: Record<string, unknown> | null;
}

interface MockEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  type: string;
  metadata: Record<string, unknown> | null;
}

interface MockFile {
  filePath: string;
  commitSha: string;
  content: string;
  byteSize: number;
}

function createMockDb(config: {
  currentRevisionId?: string;
  contentCommitSha?: string;
  nodes?: MockNode[];
  edges?: MockEdge[];
  files?: MockFile[];
  snapshotMetadata?: Record<string, unknown> | null;
}) {
  const nodes = config.nodes ?? [];
  const edges = config.edges ?? [];
  const files = config.files ?? [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const recordedGraphNodeQueries: Array<Record<string, unknown>> = [];
  const recordedFileQueries: Array<Record<string, unknown>> = [];

  const matchesClause = (
    item: { filePath: string; name?: string; content?: string },
    clause: Record<string, unknown>,
  ): boolean => {
    if (Array.isArray(clause.AND)) {
      return (clause.AND as Array<Record<string, unknown>>).every((sub) => matchesClause(item, sub));
    }
    if (Array.isArray(clause.OR)) {
      return (clause.OR as Array<Record<string, unknown>>).some((sub) => matchesClause(item, sub));
    }
    if (typeof clause.filePath === "string") {
      return item.filePath === clause.filePath;
    }
    if (clause.filePath && typeof clause.filePath === "object") {
      const fp = clause.filePath as { startsWith?: string; contains?: string; in?: string[] };
      if (fp.startsWith !== undefined && !item.filePath.startsWith(fp.startsWith)) return false;
      if (fp.contains !== undefined && !item.filePath.toLowerCase().includes(fp.contains.toLowerCase())) return false;
      if (fp.in !== undefined && !fp.in.includes(item.filePath)) return false;
    }
    if (clause.name && typeof clause.name === "object") {
      const nm = clause.name as { contains?: string; in?: string[] };
      if (nm.contains !== undefined && !(item.name ?? "").toLowerCase().includes(nm.contains.toLowerCase())) return false;
      if (nm.in !== undefined && !nm.in.includes(item.name ?? "")) return false;
    }
    if (clause.content && typeof clause.content === "object") {
      const ct = clause.content as { contains?: string };
      if (ct.contains !== undefined && !(item.content ?? "").toLowerCase().includes(ct.contains.toLowerCase())) return false;
    }
    return true;
  };

  const db = {
    recordedGraphNodeQueries,
    recordedFileQueries,
    repository: {
      findUnique: async () => ({
        currentRevisionId: config.currentRevisionId ?? "rev-1",
        contentCommitSha: config.contentCommitSha ?? "sha-1",
        currentRevision: { commitSha: config.contentCommitSha ?? "sha-1" },
      }),
    },
    graphSnapshot: {
      findUnique: async () => (config.snapshotMetadata ? { metadata: config.snapshotMetadata } : null),
    },
    graphNode: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        recordedGraphNodeQueries.push(where);
        return nodes.filter((node) => {
          const kindFilter = where.kind as { notIn?: string[] } | undefined;
          if (kindFilter?.notIn?.includes(node.kind)) return false;
          return matchesClause(node, where);
        });
      },
    },
    graphEdge: {
      findMany: async ({ where, take }: { where: Record<string, unknown>; take?: number }) => {
        const typeFilter = where.type as { in?: string[] } | undefined;
        const srcFilter = where.sourceNodeId as { in?: string[] } | undefined;
        const filtered = edges
          .filter((edge) => {
            if (typeFilter?.in && !typeFilter.in.includes(edge.type)) return false;
            if (srcFilter?.in && !srcFilter.in.includes(edge.sourceNodeId)) return false;
            return true;
          })
          .map((edge) => ({
            ...edge,
            sourceNode: nodeById.get(edge.sourceNodeId)!,
            targetNode: nodeById.get(edge.targetNodeId)!,
          }))
          .filter((edge) => edge.sourceNode && edge.targetNode);
        return typeof take === "number" ? filtered.slice(0, take) : filtered;
      },
    },
    repositoryFile: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        recordedFileQueries.push(where);
        const commitSha = where.commitSha as string | undefined;
        return files.filter((file) => {
          if (commitSha && file.commitSha !== commitSha) return false;
          return matchesClause(file, where);
        });
      },
    },
  };

  return db as unknown as Prisma.TransactionClient & {
    recordedGraphNodeQueries: Array<Record<string, unknown>>;
    recordedFileQueries: Array<Record<string, unknown>>;
  };
}

describe("Phase 1: graph traversal, architecture discovery & targeted retrieval", () => {
  it("normalizes scope prefixes and enforces directory-prefix boundaries (not substring)", () => {
    assert.equal(normalizeScopePrefix("./src/auth/"), "src/auth");
    assert.equal(normalizeScopePrefix("   "), null);
    assert.equal(isFileInScope("src/auth/login.ts", "src/auth"), true);
    assert.equal(isFileInScope("src/auth", "src/auth"), true);
    assert.equal(isFileInScope("src/auth-helper.ts", "src/auth"), false);
    assert.equal(isFileInScope("src/other/auth.ts", "src/auth"), false);
  });

  it("classifies question kinds and extracts API route hints", () => {
    assert.equal(classifyInvestigationQuestion("Which file initializes auth?").kind, "location");
    assert.equal(classifyInvestigationQuestion("Trace what happens when a user signs in until session is established.").kind, "workflow");
    assert.equal(classifyInvestigationQuestion("Explain the overall architecture and how major modules interact.").kind, "architecture");
    assert.equal(classifyInvestigationQuestion("Why does Prisma use a singleton?").kind, "why");

    const hints = extractApiRouteHints(`await fetch("/api/auth/login", { method: "POST" });`);
    assert.ok(hints.includes("src/app/api/auth/login/route.ts"));
  });

  it("traces multi-hop CALLS paths, distinguishes IMPORTS fallback, and handles cycles/duplicates", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "POST", qualifiedName: "route.POST", kind: "FUNCTION", filePath: "src/app/api/login/route.ts", startLine: 1, endLine: 10 },
      { id: "n2", name: "authenticate", qualifiedName: "auth.authenticate", kind: "FUNCTION", filePath: "src/lib/auth.ts", startLine: 1, endLine: 15 },
      { id: "n3", name: "findUser", qualifiedName: "user.findUser", kind: "FUNCTION", filePath: "src/lib/user-repo.ts", startLine: 1, endLine: 10 },
      { id: "n4", name: "helperUtil", qualifiedName: "util.helperUtil", kind: "FUNCTION", filePath: "src/lib/util.ts", startLine: 1, endLine: 5 },
    ];
    const edges: MockEdge[] = [
      {
        id: "e1", sourceNodeId: "n1", targetNodeId: "n2", type: "CALLS",
        metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/app/api/login/route.ts", sourceLine: 5 },
      },
      // Duplicate evidence site on same edge should not cause infinite loop; cycle n2 -> n1 also handled.
      {
        id: "e2", sourceNodeId: "n2", targetNodeId: "n3", type: "CALLS",
        metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/lib/auth.ts", sourceLine: 8 },
      },
      {
        id: "e3", sourceNodeId: "n2", targetNodeId: "n1", type: "CALLS",
        metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/lib/auth.ts", sourceLine: 12 },
      },
      // IMPORTS from n1 should be skipped because n1 already has execution CALLS edges
      {
        id: "e4", sourceNodeId: "n1", targetNodeId: "n4", type: "IMPORTS",
        metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/app/api/login/route.ts", sourceLine: 1 },
      },
    ];
    const db = createMockDb({ nodes, edges });
    const result = await traceGraphExecutionPaths({
      db, repositoryId: "repo-1", seedNodes: [nodes[0]!], maxDepth: 3,
    });

    assert.deepEqual(result.visitedNodeIds, ["n1", "n2", "n3"]);
    assert.ok(result.relationships.every((r) => r.isExecutionEdge === true));
    assert.ok(!result.nodes.some((n) => n.id === "n4"));
    assert.ok(result.orderedPaths.some((p) =>
      p.join("->") === "src/app/api/login/route.ts->src/lib/auth.ts->src/lib/user-repo.ts",
    ));
  });

  it("uses IMPORTS as dependency fallback when no CALLS exist and marks isExecutionEdge=false", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "Page", qualifiedName: "Page", kind: "COMPONENT", filePath: "src/app/page.tsx", startLine: 1, endLine: 10 },
      { id: "n2", name: "LoginForm", qualifiedName: "LoginForm", kind: "COMPONENT", filePath: "src/components/login-form.tsx", startLine: 1, endLine: 10 },
    ];
    const edges: MockEdge[] = [
      {
        id: "e1", sourceNodeId: "n1", targetNodeId: "n2", type: "IMPORTS",
        metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/app/page.tsx", sourceLine: 1 },
      },
    ];
    const db = createMockDb({ nodes, edges });
    const result = await traceGraphExecutionPaths({ db, repositoryId: "repo-1", seedNodes: [nodes[0]!] });
    assert.equal(result.relationships.length, 1);
    assert.equal(result.relationships[0]?.type, "IMPORTS");
    assert.equal(result.relationships[0]?.isExecutionEdge, false);
  });

  it("enforces traversal depth, node limits, and strict scope boundaries with externalLeads", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "a", qualifiedName: "a", kind: "FUNCTION", filePath: "src/api/a.ts", startLine: 1, endLine: 5 },
      { id: "n2", name: "b", qualifiedName: "b", kind: "FUNCTION", filePath: "src/api/b.ts", startLine: 1, endLine: 5 },
      { id: "n3", name: "c", qualifiedName: "c", kind: "FUNCTION", filePath: "src/api/c.ts", startLine: 1, endLine: 5 },
      { id: "n4", name: "db", qualifiedName: "db", kind: "FUNCTION", filePath: "src/lib/prisma.ts", startLine: 1, endLine: 5 },
    ];
    const edges: MockEdge[] = [
      { id: "e1", sourceNodeId: "n1", targetNodeId: "n2", type: "CALLS", metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/api/a.ts", sourceLine: 2 } },
      { id: "e2", sourceNodeId: "n2", targetNodeId: "n3", type: "CALLS", metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/api/b.ts", sourceLine: 2 } },
      { id: "e3", sourceNodeId: "n1", targetNodeId: "n4", type: "CALLS", metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/api/a.ts", sourceLine: 3 } },
    ];
    const db = createMockDb({ nodes, edges });
    const bounded = await traceGraphExecutionPaths({
      db, repositoryId: "repo-1", seedNodes: [nodes[0]!], scope: "src/api", maxDepth: 1,
    });
    assert.deepEqual(bounded.visitedNodeIds, ["n1", "n2"]);
    assert.ok(bounded.externalLeads.some((l) => l.filePath === "src/lib/prisma.ts" && l.reason === "outside-scope"));

    const nodeLimited = await traceGraphExecutionPaths({
      db, repositoryId: "repo-1", seedNodes: [nodes[0]!], maxDepth: 3, maxNodes: 2,
    });
    assert.equal(nodeLimited.nodes.length, 2);
    assert.equal(nodeLimited.truncated, true);
  });

  it("ignores stale GraphNode/GraphEdge when revision is not current", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "oldFn", qualifiedName: "oldFn", kind: "FUNCTION", filePath: "src/old.ts", startLine: 1, endLine: 5 },
    ];
    const db = createMockDb({
      currentRevisionId: "rev-2",
      contentCommitSha: "sha-2",
      nodes,
      files: [{ filePath: "src/old.ts", commitSha: "sha-1", content: "export function oldFn() { return 1; }", byteSize: 37 }],
    });
    const result = await retrieveInvestigationSources({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1",
      terms: ["old", "fn"], preferredPaths: [], scope: null, exclusionPatterns: [], skipBuiltIns: true,
    });
    assert.equal(result.relationships.length, 0);
    assert.equal(result.windows[0]?.commitSha, "sha-1");
  });

  it("ranks ambiguous symbols preferring implementations over type aliases", () => {
    const ranked = rankAmbiguousNodes([
      { name: "Session", kind: "TYPE_ALIAS", filePath: "src/types.ts", startLine: 1, endLine: 1 },
      { name: "Session", kind: "FUNCTION", filePath: "src/lib/auth.ts", startLine: 10, endLine: 40 },
    ]);
    assert.equal(ranked[0]?.filePath, "src/lib/auth.ts");
  });

  it("bridges missing HTTP/API edges from UI fetch calls to API route files", async () => {
    const files: MockFile[] = [
      {
        filePath: "src/components/login-form.tsx",
        commitSha: "sha-1",
        content: `export function LoginForm() { return fetch("/api/auth/login", { method: "POST" }); }`,
        byteSize: 85,
      },
      {
        filePath: "src/app/api/auth/login/route.ts",
        commitSha: "sha-1",
        content: `export async function POST(req: Request) { return Response.json({ ok: true }); }`,
        byteSize: 80,
      },
    ];
    const db = createMockDb({ files });
    const result = await retrieveInvestigationSources({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1",
      terms: ["login", "form"], preferredPaths: [], scope: null, exclusionPatterns: [], skipBuiltIns: true,
    });
    assert.ok(result.windows.some((w) => w.filePath === "src/app/api/auth/login/route.ts"));
  });

  it("retrieves complete functions up to 60 lines and splits oversized functions with overlap", () => {
    const lines = Array.from({ length: 150 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    const slices = expandSourceWindowsForRange(lines, 10, 100, MAX_SOURCE_WINDOW_LINES, 10);
    assert.equal(slices.length, 2);
    assert.equal(slices[0]?.startLine, 10);
    assert.equal(slices[0]?.endLine, 69);
    assert.equal(slices[1]?.startLine, 60);
    assert.equal(slices[1]?.endLine, 100);
    assert.ok(slices.every((s) => s.lines.length <= MAX_SOURCE_WINDOW_LINES));

    const windows = rankSourceWindows(
      [{ filePath: "src/handler.ts", commitSha: "sha-99", content: lines.join("\n") }],
      ["line15"],
      [{ filePath: "src/handler.ts", name: "handleRequest", startLine: 10, endLine: 45 }],
      [],
    ).windows;
    assert.equal(windows[0]?.startLine, 8);
    assert.equal(windows[0]?.endLine, 47);
    assert.equal(windows[0]?.commitSha, "sha-99");
  });

  it("performs targeted retrieval with GraphNode bounds, fallback, commit consistency, and secret/AI exclusions", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "createSession", qualifiedName: "createSession", kind: "FUNCTION", filePath: "src/lib/auth.ts", startLine: 5, endLine: 12 },
    ];
    const files: MockFile[] = [
      {
        filePath: "src/lib/auth.ts",
        commitSha: "sha-1",
        content: Array.from({ length: 20 }, (_, i) => `// line ${i + 1}`).join("\n"),
        byteSize: 200,
      },
      {
        filePath: ".env.local",
        commitSha: "sha-1",
        content: "SECRET=123",
        byteSize: 10,
      },
      {
        filePath: "src/excluded/internal.ts",
        commitSha: "sha-1",
        content: "export const secretHelper = 1;",
        byteSize: 30,
      },
    ];
    const db = createMockDb({ nodes, files });
    const res = await retrieveTargetedWindows({
      db,
      repositoryId: "repo-1",
      revisionId: "rev-1",
      commitSha: "sha-1",
      targets: [
        { symbolName: "createSession" },
        { filePath: ".env.local" },
        { filePath: "src/excluded/internal.ts" },
        { filePath: "src/outside/file.ts" },
      ],
      scope: "src",
      exclusionPatterns: ["src/excluded/**"],
      skipBuiltIns: true,
    });
    assert.equal(res.windows.length, 1);
    assert.equal(res.windows[0]?.filePath, "src/lib/auth.ts");
    assert.equal(res.windows[0]?.startLine, 3);
    assert.equal(res.windows[0]?.endLine, 14);

    // Fallback when graph is stale (rev-old != rev-1)
    const staleRes = await retrieveTargetedWindows({
      db,
      repositoryId: "repo-1",
      revisionId: "rev-old",
      commitSha: "sha-1",
      targets: [{ filePath: "src/lib/auth.ts", lineHint: 10 }],
      scope: "src",
      exclusionPatterns: [],
      skipBuiltIns: true,
    });
    assert.equal(staleRes.windows.length, 1);
    assert.equal(staleRes.windows[0]?.startLine, 1);
  });

  it("discovers repository architecture from persisted GraphSnapshot.metadata.moduleGraph and entry points", async () => {
    const db = createMockDb({
      snapshotMetadata: {
        moduleGraph: {
          nodes: [
            { id: "src/app/api", name: "app/api", layer: "API", bandLayer: "API", fileCount: 1, path: "src/app/api", inferred: false },
            { id: "src/lib/services", name: "services", layer: "Service", bandLayer: "Service", fileCount: 1, path: "src/lib/services", inferred: false },
          ],
          edges: [{ id: "m1", from: "src/app/api", to: "src/lib/services", type: "IMPORTS", verified: true, count: 1 }],
          edgeEvidence: {},
        },
      },
      files: [
        { filePath: "src/app/api/orders/route.ts", commitSha: "sha-1", content: "export async function POST() {}", byteSize: 31 },
        { filePath: "src/lib/services/order-service.ts", commitSha: "sha-1", content: "export function createOrder() {}", byteSize: 32 },
        { filePath: "src/lib/prisma.ts", commitSha: "sha-1", content: "export const prisma = {};", byteSize: 25 },
        { filePath: "src/components/order-form.tsx", commitSha: "sha-1", content: "export function OrderForm() {}", byteSize: 30 },
      ],
    });
    const arch = await discoverRepositoryArchitecture({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1", scope: null,
    });
    assert.equal(arch.modules.length, 2);
    assert.equal(arch.moduleEdges.length, 1);
    assert.deepEqual(arch.entryPoints.api, ["src/app/api/orders/route.ts"]);
    assert.deepEqual(arch.entryPoints.service, ["src/lib/services/order-service.ts"]);
    assert.deepEqual(arch.entryPoints.ui, ["src/components/order-form.tsx"]);
  });

  it("combines Prisma scope and search-term OR filters via AND without overwriting either", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "loginUser", qualifiedName: "loginUser", kind: "FUNCTION", filePath: "src/auth/login.ts", startLine: 1, endLine: 5 },
      { id: "n2", name: "unrelatedAuth", qualifiedName: "unrelatedAuth", kind: "FUNCTION", filePath: "src/auth/other.ts", startLine: 1, endLine: 5 },
      { id: "n3", name: "loginUser", qualifiedName: "loginUser", kind: "FUNCTION", filePath: "src/billing/login.ts", startLine: 1, endLine: 5 },
    ];
    const files: MockFile[] = [
      { filePath: "src/auth/login.ts", commitSha: "sha-1", content: "export function loginUser() { return true; }", byteSize: 44 },
      { filePath: "src/auth/other.ts", commitSha: "sha-1", content: "export function unrelatedAuth() { return false; }", byteSize: 49 },
      { filePath: "src/billing/login.ts", commitSha: "sha-1", content: "export function loginUser() { return false; }", byteSize: 45 },
    ];
    const db = createMockDb({ nodes, files });
    const res = await retrieveInvestigationSources({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1",
      terms: ["login"], preferredPaths: [], scope: "src/auth", exclusionPatterns: [], skipBuiltIns: true,
    });

    assert.ok(res.windows.some((w) => w.filePath === "src/auth/login.ts"));
    assert.ok(!res.windows.some((w) => w.filePath === "src/billing/login.ts"));
    assert.ok(Array.isArray(db.recordedGraphNodeQueries[0]?.AND));
    assert.ok(db.recordedFileQueries.some((q) => Array.isArray(q.AND)));
  });

  it("preserves graph-traced downstream CALLS callees even with zero lexical query-term hits", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "handleLogin", qualifiedName: "handleLogin", kind: "FUNCTION", filePath: "src/api/login.ts", startLine: 1, endLine: 5 },
      { id: "n2", name: "persistSession", qualifiedName: "persistSession", kind: "FUNCTION", filePath: "src/db/store.ts", startLine: 1, endLine: 5 },
      { id: "n3", name: "unusedUtil", qualifiedName: "unusedUtil", kind: "FUNCTION", filePath: "src/utils/unused.ts", startLine: 1, endLine: 5 },
    ];
    const edges: MockEdge[] = [
      { id: "e1", sourceNodeId: "n1", targetNodeId: "n2", type: "CALLS", metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/api/login.ts", sourceLine: 2 } },
      { id: "e2", sourceNodeId: "n1", targetNodeId: "n3", type: "IMPORTS", metadata: { confidence: "confirmed", resolutionStatus: "resolved", sourceFilePath: "src/api/login.ts", sourceLine: 1 } },
    ];
    const files: MockFile[] = [
      { filePath: "src/api/login.ts", commitSha: "sha-1", content: "import { unusedUtil } from '../utils/unused';\nexport function handleLogin() { return persistSession(); }", byteSize: 100 },
      { filePath: "src/db/store.ts", commitSha: "sha-1", content: "export function persistSession() { return { ok: true }; }", byteSize: 57 },
      { filePath: "src/utils/unused.ts", commitSha: "sha-1", content: "export function unusedUtil() { return 0; }", byteSize: 42 },
    ];
    const db = createMockDb({ nodes, edges, files });
    const res = await retrieveInvestigationSources({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1",
      terms: ["login"], preferredPaths: [], scope: null, exclusionPatterns: [], skipBuiltIns: true,
    });

    const storeWindow = res.windows.find((w) => w.filePath === "src/db/store.ts");
    assert.ok(storeWindow, "Downstream CALLS callee should be retained despite zero 'login' lexical hits");
    assert.ok(storeWindow.ranking?.reasons.includes("execution path"));
  });

  it("prioritizes ambiguous symbols in retrieveTargetedWindows by implementation and preferred execution path", async () => {
    const nodes: MockNode[] = [
      { id: "n1", name: "validateInput", qualifiedName: "types.validateInput", kind: "TYPE_ALIAS", filePath: "src/types.ts", startLine: 1, endLine: 1 },
      { id: "n2", name: "validateInput", qualifiedName: "other.validateInput", kind: "FUNCTION", filePath: "src/other/validate.ts", startLine: 1, endLine: 10 },
      { id: "n3", name: "validateInput", qualifiedName: "auth.validateInput", kind: "FUNCTION", filePath: "src/auth/validate.ts", startLine: 1, endLine: 10 },
    ];
    const files: MockFile[] = [
      { filePath: "src/types.ts", commitSha: "sha-1", content: "export type validateInput = (x: string) => boolean;", byteSize: 51 },
      { filePath: "src/other/validate.ts", commitSha: "sha-1", content: "export function validateInput() {\n  return true;\n}", byteSize: 49 },
      { filePath: "src/auth/validate.ts", commitSha: "sha-1", content: "export function validateInput() {\n  return checkToken();\n}", byteSize: 57 },
    ];
    const db = createMockDb({ nodes, files });
    const res = await retrieveTargetedWindows({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1",
      targets: [{ symbolName: "validateInput" }],
      scope: null, exclusionPatterns: [], skipBuiltIns: true,
      preferredPaths: ["src/auth/validate.ts"],
    });

    assert.equal(res.windows[0]?.filePath, "src/auth/validate.ts");
  });

  it("extracts dynamic template-literal API route hints without inventing identifiers", () => {
    const hints = extractApiRouteHints("await fetch(`/api/investigations/${id}/cancel`, { method: 'POST' });");
    assert.ok(hints.includes("src/app/api/investigations/[id]/cancel/route.ts"));
  });

  it("excludes root module '.' in discoverRepositoryArchitecture when scope is a subdirectory", async () => {
    const db = createMockDb({
      snapshotMetadata: {
        moduleGraph: {
          nodes: [
            { id: "root", name: "(root)", layer: "Unassigned", bandLayer: "Unassigned", fileCount: 1, path: ".", inferred: true },
            { id: "src/app/api", name: "app/api", layer: "API", bandLayer: "API", fileCount: 1, path: "src/app/api", inferred: false },
          ],
          edges: [],
          edgeEvidence: {},
        },
      },
      files: [
        { filePath: "src/app/api/health/route.ts", commitSha: "sha-1", content: "export function GET() {}", byteSize: 24 },
      ],
    });
    const arch = await discoverRepositoryArchitecture({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1", scope: "src/app/api",
    });
    assert.deepEqual(arch.modules.map((m) => m.id), ["src/app/api"]);
  });

  it("retrieves non-TS/JS files safely in retrieveTargetedWindows without AST graph metadata", async () => {
    const files: MockFile[] = [
      {
        filePath: "prisma/schema.prisma",
        commitSha: "sha-1",
        content: "datasource db {\n  provider = \"postgresql\"\n}\n\nmodel User {\n  id String @id\n  email String @unique\n}",
        byteSize: 96,
      },
      {
        filePath: "scripts/worker.py",
        commitSha: "sha-1",
        content: "def process_job(job_id):\n    return job_id\n",
        byteSize: 42,
      },
    ];
    const db = createMockDb({ files });
    const res = await retrieveTargetedWindows({
      db, repositoryId: "repo-1", revisionId: "rev-1", commitSha: "sha-1",
      targets: [
        { filePath: "prisma/schema.prisma", symbolName: "User" },
        { filePath: "scripts/worker.py", symbolName: "process_job" },
      ],
      scope: null, exclusionPatterns: [], skipBuiltIns: true,
    });
    assert.equal(res.windows.length, 2);
    assert.ok(res.windows.some((w) => w.filePath === "prisma/schema.prisma" && w.lines.some((l) => l.includes("model User"))));
    assert.ok(res.windows.some((w) => w.filePath === "scripts/worker.py" && w.lines.some((l) => l.includes("def process_job"))));
  });
});
