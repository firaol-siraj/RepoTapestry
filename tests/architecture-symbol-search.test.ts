import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getArchitectureGraphForUser } from "../src/lib/services/architecture-service";
import { searchCodeForUser } from "../src/lib/services/code-search-service";
import { ServiceError } from "../src/lib/services/errors";
import type { GitHubClient } from "../src/lib/integrations/github-client";

type Row = { id: string; repositoryId: string; kind: string; name: string; filePath: string; startLine: number; language: string };
type Where = Record<string, unknown>;

function matches(row: Record<string, unknown>, where: Where): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (value as Where[]).every((part) => matches(row, part));
    if (key === "OR") return (value as Where[]).some((part) => matches(row, part));
    if (key === "NOT") return !matches(row, value as Where);
    const actual = row[key];
    if (value === null || typeof value !== "object") return actual === value;
    const filter = value as { in?: unknown[]; notIn?: unknown[]; not?: unknown; gt?: string; startsWith?: string; contains?: string; mode?: string };
    if (filter.in && !filter.in.includes(actual)) return false;
    if (filter.notIn?.includes(actual)) return false;
    if (filter.not !== undefined && actual === filter.not) return false;
    if (filter.gt !== undefined && String(actual) <= filter.gt) return false;
    if (filter.startsWith !== undefined && !String(actual).startsWith(filter.startsWith)) return false;
    if (filter.contains !== undefined) {
      const text = String(actual);
      return filter.mode === "insensitive"
        ? text.toLowerCase().includes(filter.contains.toLowerCase()) : text.includes(filter.contains);
    }
    return true;
  });
}

function fixture(extra: Row[] = [], edgeTotal = 0) {
  const date = new Date("2026-01-01T00:00:00Z");
  const revision = { id: "rev", commitSha: "abc123", branch: "main", indexedAt: date, indexingStatus: "READY" };
  const repo = {
    id: "repo", workspaceId: "ws", owner: "acme", name: "app", fullName: "acme/app",
    defaultBranch: "main", indexingStatus: "READY", currentRevisionId: "rev",
    currentRevision: revision, contentCommitSha: "abc123", contentIndexedAt: date, lastIndexedAt: date,
  };
  const modules = [
    { id: "root", name: "root", path: ".", layer: "Unassigned", bandLayer: "Data", fileCount: 1 },
    { id: "src", name: "src", path: "src", layer: "Data", bandLayer: "Data", fileCount: 1 },
    ...(["Service", "API", "UI"] as const).map((layer) => ({
      id: layer, name: layer, path: `src/${layer.toLowerCase()}`, layer, bandLayer: layer, fileCount: 1,
    })),
  ];
  const makeNode = (id: string, name: string, filePath: string): Row => ({
    id, repositoryId: "repo", name, filePath, kind: "FUNCTION", startLine: 21, language: "typescript",
  });
  const nodes = [
    ...Array.from({ length: 260 }, (_, i) => makeNode(`a${String(i).padStart(4, "0")}`, `other${i}`, "src/other.ts")),
    makeNode("z1", "registerUser", "src/service/user.ts"),
    makeNode("z2", "registerUserApi", "src/api/user.ts"),
    makeNode("z3", "registerUserUI", "src/ui/user.ts"),
    makeNode("z4", "registerUserData", "src/db.ts"),
    makeNode("z5", "registerUserLoose", "misc/user.ts"),
    ...extra,
  ];
  const matching = nodes.filter((node) => node.name.startsWith("registerUser"));
  const pairs = matching.flatMap((source) => matching
    .filter((target) => source.id !== target.id)
    .map((target) => ({ sourceNodeId: source.id, targetNodeId: target.id })));
  const edges = pairs.slice(0, edgeTotal).map((pair, i) => ({
    id: `e${String(i).padStart(4, "0")}`, repositoryId: "repo", ...pair, type: "CALLS",
  }));
  const files = nodes.map((node) => ({
    id: node.id, repositoryId: node.repositoryId, commitSha: "abc123", filePath: node.filePath,
    language: node.language, content: "\n".repeat(20) + `export function ${node.name}() {}`,
  }));
  const db = {
    workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
    workspace: { findMany: async () => [{
      id: "ws", name: "ws", slug: "ws", members: [{ role: "MEMBER" }], _count: { members: 1, repositories: 1 },
    }] },
    repository: { findUnique: async () => repo, findMany: async () => [repo] },
    repositoryRevision: {
      findUnique: async () => revision,
      findFirst: async ({ where }: { where: { OR: Where[] } }) =>
        where.OR.some((part) => Object.values(part).includes("old")) ? { ...revision, id: "old", commitSha: "old" } : revision,
    },
    graphSnapshot: { findUnique: async () => ({ metadata: { moduleGraph: { nodes: modules, edges: [], edgeEvidence: {} } } }) },
    graphNode: {
      count: async ({ where }: { where: Where }) => nodes.filter((node) => matches(node, where)).length,
      findMany: async ({ where, orderBy, skip = 0, take }: { where: Where; orderBy?: unknown; skip?: number; take?: number }) => {
        const rows = nodes.filter((node) => matches(node, where));
        const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
        rows.sort((a, b) => {
          for (const order of orders) {
            for (const [key, direction] of Object.entries(order as Record<string, string>)) {
              const delta = String(a[key as keyof Row]).localeCompare(String(b[key as keyof Row]));
              if (delta) return direction === "asc" ? delta : -delta;
            }
          }
          return 0;
        });
        return rows.slice(skip, take === undefined ? undefined : skip + take);
      },
    },
    graphEdge: {
      count: async ({ where }: { where: Where }) => edges.filter((edge) => {
        const { sourceNode, targetNode, ...fields } = where;
        const source = nodes.find((node) => node.id === edge.sourceNodeId);
        const target = nodes.find((node) => node.id === edge.targetNodeId);
        return matches(edge, fields) && source && target &&
          (!sourceNode || matches(source, (sourceNode as { is: Where }).is)) &&
          (!targetNode || matches(target, (targetNode as { is: Where }).is));
      }).length,
      findMany: async ({ where, take }: { where: Where; take: number }) =>
        edges.filter((edge) => matches(edge, where)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, take),
    },
    repositoryFile: { findMany: async ({ where, skip = 0, take }: { where: Where; skip?: number; take?: number }) =>
      files.filter((file) => matches(file, where)).slice(skip, take === undefined ? undefined : skip + take) },
  };
  const githubClient: GitHubClient = {
    listAccessibleRepositories: async () => { throw new Error("unused"); },
    getRepositoryById: async () => { throw new Error("unused"); },
    getRepositoryByFullName: async () => ({
      externalId: "1", owner: "acme", name: "app", fullName: "acme/app", description: null,
      visibility: "PRIVATE", defaultBranch: "main", url: "https://github.com/acme/app",
    }),
  };
  return { repo, nodes, deps: { db: db as never, githubClient, getAccessToken: async () => "test", skipCache: true } };
}

describe("architecture symbol search", () => {
  it("finds a symbol beyond the first 250 and agrees with Code Search on its location", async () => {
    const { deps } = fixture();
    const graph = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "registerUser", ref: "abc123" }, deps);
    assert.equal(graph.totals.nodes, 5);
    assert.equal(graph.commit, "abc123");
    assert.equal(graph.nodes.find((n) => n.name === "registerUser")?.path, "src/service/user.ts");
    assert.equal(graph.nodes.find((n) => n.name === "registerUser")?.startLine, 21);
    const search = await searchCodeForUser("user", { q: "registerUser", scope: "symbols", repo: ["acme/app"], branch: "main" }, deps);
    const location = search.groups.find((g) => g.path === "src/service/user.ts");
    assert.equal(location?.commit, graph.commit);
    assert.ok(location?.matches.some((m) => m.line === 21 && m.isDefinition));
  });

  it("paginates equal names and locations deterministically without duplicates", async () => {
    const extra = Array.from({ length: 11 }, (_, i): Row => ({
      id: `zz${String(i).padStart(2, "0")}`, repositoryId: "repo", kind: "FUNCTION",
      name: "registerUser", filePath: "src/service/user.ts", startLine: 21, language: "typescript",
    }));
    const { deps } = fixture(extra.reverse());
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "registerUser", limit: 3, cursor }, deps);
      assert.equal(page.totals.nodes, 16);
      assert.equal(page.truncated, true);
      ids.push(...page.nodes.map((n) => n.id));
      cursor = page.symbolPagination?.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(ids.length, 16);
    assert.equal(new Set(ids).size, 16);
    const first = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "registerUser", limit: 3 }, deps);
    assert.deepEqual(first.nodes.map((node) => node.id), ids.slice(0, 3));
    assert.deepEqual(first.nodes.map((node) => node.layer), ["UI", "API", "Service"]);
  });

  it("advances through all layers and reports ranges for a 1,000-symbol search", async () => {
    const paths = ["src/ui/view.ts", "src/api/route.ts", "src/service/user.ts", "src/db.ts", "misc/file.ts"];
    const extra = Array.from({ length: 1000 }, (_, i): Row => ({
      id: `bulk${String(i).padStart(4, "0")}`, repositoryId: "repo", kind: "FUNCTION",
      name: `bulkSymbol${i}`, filePath: paths[Math.floor(i / 200)]!, startLine: i + 1, language: "typescript",
    }));
    const { deps } = fixture(extra);
    const ids = new Set<string>();
    let cursor: string | undefined;
    let offset = 0;
    do {
      const page = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "bulkSymbol", limit: 40, cursor }, deps);
      assert.equal(page.totals.nodes, 1000);
      assert.equal(page.symbolPagination?.offset, offset);
      assert.equal(page.nodes.length, 40);
      assert.deepEqual(new Set(page.nodes.map((node) => node.layer)), new Set(["UI", "API", "Service", "Data", "Unassigned"]));
      for (const node of page.nodes) {
        assert.ok(!ids.has(node.id));
        ids.add(node.id);
      }
      offset += page.nodes.length;
      cursor = page.symbolPagination?.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(offset, 1000);
    assert.equal(ids.size, 1000);
  });

  it("rotates layers even when the page size is smaller than the layer count", async () => {
    const { deps } = fixture();
    let cursor: string | undefined;
    const layers: string[] = [];
    do {
      const page = await getArchitectureGraphForUser("user", "repo", {
        depth: "symbols", q: "registerUser", limit: 1, cursor,
      }, deps);
      layers.push(...page.nodes.map((node) => node.layer));
      cursor = page.symbolPagination?.nextCursor ?? undefined;
    } while (cursor);
    assert.deepEqual(layers, ["UI", "API", "Service", "Data", "Unassigned"]);
  });

  it("uses the most specific module for both classification and category filtering", async () => {
    const { deps } = fixture();
    for (const [layer, expected] of [
      ["Service", "z1"], ["API", "z2"], ["UI", "z3"], ["Data", "z4"], ["Unassigned", "z5"],
    ]) {
      const graph = await getArchitectureGraphForUser("user", "repo", {
        depth: "symbols", q: "registerUser", layers: [layer],
      }, deps);
      assert.deepEqual(graph.nodes.map((n) => n.id), [expected]);
      assert.equal(graph.nodes[0]?.layer, layer);
      assert.equal(graph.totals.nodes, 1);
    }
  });

  it("preserves focused exploration without a search query", async () => {
    const { deps } = fixture();
    const graph = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", focus: "Service", limit: 200 }, deps);
    assert.ok(graph.nodes.some((n) => n.id === "z1"));
    assert.ok(graph.nodes.every((n) => n.path.startsWith("src/service/")));
    const all = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", limit: 40 }, deps);
    assert.equal(all.totals.nodes, 265);
    assert.deepEqual(new Set(all.nodes.map((node) => node.layer)), new Set(["UI", "API", "Service", "Data", "Unassigned"]));
  });

  it("rejects historical revisions and cursors from another revision", async () => {
    const { deps } = fixture();
    await assert.rejects(() => getArchitectureGraphForUser("user", "repo", { depth: "symbols", ref: "old" }, deps),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 409);
    const cursor = Buffer.from(JSON.stringify({ revisionId: "old", positions: { Service: "z1" }, nextLayer: 0, offset: 1 })).toString("base64url");
    await assert.rejects(() => getArchitectureGraphForUser("user", "repo", { depth: "symbols", cursor }, deps),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 409);
  });

  it("reports edge truncation and includes only edges between returned nodes", async () => {
    const extra = Array.from({ length: 20 }, (_, i): Row => ({
      id: `zz${i}`, repositoryId: "repo", kind: "FUNCTION", name: `registerUserExtra${i}`,
      filePath: "src/service/user.ts", startLine: 22 + i, language: "typescript",
    }));
    const { deps } = fixture(extra, 202);
    const graph = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "registerUser", limit: 40 }, deps);
    const ids = new Set(graph.nodes.map((n) => n.id));
    assert.equal(graph.totals.edges, 202);
    assert.equal(graph.edges.length, 200);
    assert.equal(graph.symbolPagination?.edgesTruncated, true);
    assert.equal(graph.symbolPagination?.nextCursor, null);
    assert.equal(graph.truncated, true);
    assert.ok(graph.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to)));
    const firstPage = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "registerUser", limit: 2 }, deps);
    assert.equal(firstPage.totals.edges, 202);
    assert.equal(firstPage.symbolPagination?.edgesTruncated, true);
    assert.ok(firstPage.edges.every((edge) =>
      firstPage.nodes.some((node) => node.id === edge.from) && firstPage.nodes.some((node) => node.id === edge.to)));
    const empty = await getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "missing" }, deps);
    assert.deepEqual(empty.totals, { nodes: 0, edges: 0 });
    assert.equal(empty.truncated, false);
  });

  it("validates search and cursor input", async () => {
    const { deps } = fixture();
    await assert.rejects(() => getArchitectureGraphForUser("user", "repo", { depth: "symbols", q: "x".repeat(161) }, deps));
    await assert.rejects(() => getArchitectureGraphForUser("user", "repo", { depth: "symbols", cursor: "invalid" }, deps),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 400);
  });
});
