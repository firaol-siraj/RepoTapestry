import assert from "node:assert/strict";
import test from "node:test";
import {
  ALL_LAYERS,
  describeModuleRole,
  describeSymbolRole,
  formatSymbolKind,
  getEdgeTypeDescription,
  getEdgeTypeLabel,
  LAYER_META,
} from "@/components/architecture/architecture-constants";

test("architecture UI constants cover all five layers with Unclassified label", () => {
  assert.deepEqual(ALL_LAYERS, ["UI", "API", "Service", "Data", "Unassigned"]);
  assert.equal(LAYER_META.Unassigned.label, "Unclassified");
  assert.equal(LAYER_META.UI.dotColor, "#FBBF24");
  assert.equal(LAYER_META.API.dotColor, "#38BDF8");
  assert.equal(LAYER_META.Service.dotColor, "#7D84FF");
  assert.equal(LAYER_META.Data.dotColor, "#34D399");
  assert.equal(LAYER_META.Unassigned.dotColor, "#727183");
});

test("architecture UI helpers format supported symbol kinds and edge types", () => {
  assert.equal(formatSymbolKind("FUNCTION"), "Function");
  assert.equal(formatSymbolKind("TYPE_ALIAS"), "Type");
  assert.equal(formatSymbolKind("COMPONENT"), "Component");
  assert.equal(formatSymbolKind(undefined), "Symbol");

  assert.equal(getEdgeTypeLabel("IMPORTS"), "Imports");
  assert.equal(getEdgeTypeLabel("CALLS"), "Calls");
  assert.equal(getEdgeTypeLabel("REFERENCES"), "References");
  assert.ok(getEdgeTypeDescription("CALLS").includes("Invokes"));
});

test("describeModuleRole and describeSymbolRole derive honest descriptions from indexed metadata", () => {
  const modDesc = describeModuleRole({
    id: "src/lib/services",
    name: "services",
    layer: "Service",
    bandLayer: "Service",
    fileCount: 4,
    path: "src/lib/services",
  });
  assert.ok(modDesc.includes("Service layer module"));
  assert.ok(modDesc.includes("src/lib/services"));
  assert.ok(modDesc.includes("4 indexed source files"));

  const symDesc = describeSymbolRole({
    id: "sym_1",
    name: "getArchitectureGraphForUser",
    layer: "Service",
    bandLayer: "Service",
    fileCount: 1,
    path: "src/lib/services/architecture-service.ts",
    kind: "FUNCTION",
  });
  assert.ok(symDesc.includes("Function symbol"));
  assert.ok(symDesc.includes("Service layer"));
  assert.ok(symDesc.includes("src/lib/services/architecture-service.ts"));
});
