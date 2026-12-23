import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { diffGraphs } from "../src/lib/indexing/graph-diff";
import type {
  ParsedGraphEdge,
  ParsedGraphNode,
} from "../src/lib/parsing/graph-types";

function makeNode(
  externalKey: string,
  overrides: Partial<ParsedGraphNode> = {},
): ParsedGraphNode {
  return {
    externalKey,
    kind: "FUNCTION",
    name: externalKey.split("::").pop() ?? externalKey,
    qualifiedName: externalKey.split("::").pop() ?? externalKey,
    filePath: externalKey.split("::")[0] ?? "src/index.ts",
    language: "typescript",
    startLine: 1,
    endLine: 3,
    startColumn: 1,
    endColumn: 2,
    signature: "function fn()",
    contentHash: "hash-1",
    metadata: { exported: true, async: false },
    ...overrides,
  };
}

function makeEdge(
  sourceExternalKey: string,
  targetExternalKey: string,
  type: ParsedGraphEdge["type"] = "CALLS",
  metadata: Record<string, unknown> | null = null,
): ParsedGraphEdge {
  return {
    sourceExternalKey,
    targetExternalKey,
    type,
    metadata,
  };
}

describe("diffGraphs", () => {
  it("detects all nodes and edges as ADDED on first indexing", () => {
    const n1 = makeNode("src/a.ts", { kind: "FILE", name: "a.ts" });
    const n2 = makeNode("src/a.ts::foo");
    const e1 = makeEdge("src/a.ts", "src/a.ts::foo", "CONTAINS");

    const diff = diffGraphs({ nodes: [], edges: [] }, { nodes: [n1, n2], edges: [e1] });

    assert.equal(diff.summary.addedNodes, 2);
    assert.equal(diff.summary.addedEdges, 1);
    assert.equal(diff.summary.modifiedNodes, 0);
    assert.equal(diff.summary.deletedNodes, 0);
    assert.equal(diff.summary.totalChanges, 3);
    assert.equal(diff.summary.hasChanges, true);
  });

  it("returns zero changes for unchanged graphs regardless of metadata key order", () => {
    const prevNode = makeNode("src/a.ts::foo", {
      metadata: { exported: true, async: false },
    });
    const nextNode = makeNode("src/a.ts::foo", {
      metadata: { async: false, exported: true },
    });
    const prevEdge = makeEdge("src/a.ts", "src/a.ts::foo", "CONTAINS", {
      a: 1,
      b: 2,
    });
    const nextEdge = makeEdge("src/a.ts", "src/a.ts::foo", "CONTAINS", {
      b: 2,
      a: 1,
    });

    const diff = diffGraphs(
      { nodes: [prevNode], edges: [prevEdge] },
      { nodes: [nextNode], edges: [nextEdge] },
    );

    assert.equal(diff.summary.totalChanges, 0);
    assert.equal(diff.summary.hasChanges, false);
    assert.equal(diff.changes.length, 0);
  });

  it("detects added, modified, and deleted nodes and edges simultaneously in deterministic order", () => {
    const unchanged = makeNode("src/a.ts", { kind: "FILE", name: "a.ts" });
    const modifiedBefore = makeNode("src/a.ts::keepAndChange", {
      contentHash: "old-hash",
      endLine: 10,
    });
    const modifiedAfter = makeNode("src/a.ts::keepAndChange", {
      contentHash: "new-hash",
      endLine: 15,
    });
    const deletedNode = makeNode("src/a.ts::removed");
    const addedNode = makeNode("src/a.ts::added");

    const keptEdge = makeEdge("src/a.ts", "src/a.ts::keepAndChange", "CONTAINS");
    const modifiedEdgeBefore = makeEdge("src/a.ts", "src/a.ts", "IMPORTS", {
      specifier: "./a",
      isTypeOnly: false,
    });
    const modifiedEdgeAfter = makeEdge("src/a.ts", "src/a.ts", "IMPORTS", {
      specifier: "./a",
      isTypeOnly: true,
    });
    const deletedEdge = makeEdge("src/a.ts", "src/a.ts::removed", "CONTAINS");
    const addedEdge = makeEdge("src/a.ts", "src/a.ts::added", "CONTAINS");

    const diff = diffGraphs(
      {
        nodes: [unchanged, modifiedBefore, deletedNode],
        edges: [keptEdge, modifiedEdgeBefore, deletedEdge],
      },
      {
        nodes: [addedNode, modifiedAfter, unchanged],
        edges: [addedEdge, modifiedEdgeAfter, keptEdge],
      },
    );

    assert.equal(diff.summary.addedNodes, 1);
    assert.equal(diff.summary.modifiedNodes, 1);
    assert.equal(diff.summary.deletedNodes, 1);
    assert.equal(diff.summary.addedEdges, 1);
    assert.equal(diff.summary.modifiedEdges, 1);
    assert.equal(diff.summary.deletedEdges, 1);
    assert.equal(diff.summary.totalChanges, 6);

    assert.equal(diff.nodeChanges.added[0].entityKey, "src/a.ts::added");
    assert.equal(
      diff.nodeChanges.modified[0].entityKey,
      "src/a.ts::keepAndChange",
    );
    assert.equal(diff.nodeChanges.deleted[0].entityKey, "src/a.ts::removed");

    assert.equal(
      diff.edgeChanges.added[0].entityKey,
      "src/a.ts::CONTAINS::src/a.ts::added",
    );
    assert.equal(
      diff.edgeChanges.modified[0].entityKey,
      "src/a.ts::IMPORTS::src/a.ts",
    );
    assert.equal(
      diff.edgeChanges.deleted[0].entityKey,
      "src/a.ts::CONTAINS::src/a.ts::removed",
    );
  });
});
