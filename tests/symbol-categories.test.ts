import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ArchitectureGraphNode, ArchitectureLayer } from "../src/lib/architecture/types";
import { findSymbolGraphNode, inSymbolCategory, SYMBOL_CATEGORIES, symbolCategoryLabel } from "../src/lib/architecture/symbol-categories";

describe("symbol categories", () => {
  const layers: ArchitectureLayer[] = ["UI", "API", "Service", "Data", "Unassigned"];
  const nodes: ArchitectureGraphNode[] = layers.map((layer, index) => ({
    id: String(index), name: "findItem", layer,
    bandLayer: layer === "Unassigned" ? "Data" : layer,
    path: `src/${index}.ts`, fileCount: 1,
  }));

  it("filters by the graph's actual layer, including unclassified", () => {
    assert.equal(nodes.filter((node) => inSymbolCategory(node, "all")).length, 5);
    for (const layer of layers) {
      assert.deepEqual(nodes.filter((node) => inSymbolCategory(node, layer)).map((node) => node.layer), [layer]);
    }
    assert.equal(symbolCategoryLabel("Unassigned"), "Unclassified");
    assert.equal(SYMBOL_CATEGORIES.length, 6);
    assert.equal([nodes[0]!].filter((node) => inSymbolCategory(node, "API")).length, 0);
  });

  it("uses file and symbol identity and leaves ambiguous matches unclassified", () => {
    assert.equal(findSymbolGraphNode(nodes, "src/2.ts", "function findItem()", "findItem")?.layer, "Service");
    assert.equal(findSymbolGraphNode(nodes, "src/2.ts", "function findItems()", "findItem"), undefined);
    assert.equal(findSymbolGraphNode([...nodes, nodes[2]!], "src/2.ts", "findItem()", "findItem"), undefined);
  });
});
