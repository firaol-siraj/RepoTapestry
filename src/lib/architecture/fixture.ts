import type {
  ArchitectureEdgeDetailResponse,
  ArchitectureGraphResponse,
  ArchitectureModuleDetailResponse,
  ArchitectureRevisionOption,
} from "@/lib/architecture/types";

export const STITCH_ARCH_FIXTURE_REVISIONS: readonly ArchitectureRevisionOption[] = [
  {
    id: "rev_1",
    commitSha: "a4f9c21",
    branch: "main",
    indexingStatus: "READY",
    indexedAt: "2026-12-16T08:00:00.000Z",
  },
];

export const STITCH_ARCH_FIXTURE_GRAPH: ArchitectureGraphResponse = {
  repositoryId: "acme-platform",
  workspaceId: "acme-eng",
  repo: "acme/acme-platform",
  ref: "main",
  commit: "a4f9c21",
  indexedAt: "2026-12-16T08:00:00.000Z",
  indexingStatus: "READY",
  contentIndexed: true,
  stale: null,
  depth: "modules",
  layers: ["UI", "API", "Service", "Data"],
  nodes: [
    {
      id: "checkout-web",
      name: "checkout-web",
      layer: "UI",
      bandLayer: "UI",
      fileCount: 18,
      path: "apps/checkout-web",
    },
    {
      id: "checkout-api",
      name: "checkout-api",
      layer: "API",
      bandLayer: "API",
      fileCount: 24,
      path: "apps/checkout-api",
    },
    {
      id: "graphql-router",
      name: "graphql-router",
      layer: "API",
      bandLayer: "API",
      fileCount: 16,
      path: "apps/graphql-router",
    },
    {
      id: "auth-session",
      name: "auth-session",
      layer: "Service",
      bandLayer: "Service",
      fileCount: 12,
      path: "src/auth-session",
    },
    {
      id: "billing-engine",
      name: "billing-engine",
      layer: "Service",
      bandLayer: "Service",
      fileCount: 34,
      path: "src/billing",
    },
    {
      id: "webhook-worker",
      name: "webhook-worker",
      layer: "Service",
      bandLayer: "Service",
      fileCount: 15,
      path: "src/webhook-worker",
    },
    {
      id: "ledger-postgres",
      name: "ledger-postgres",
      layer: "Data",
      bandLayer: "Data",
      fileCount: 19,
      path: "src/ledger-postgres",
    },
    {
      id: "event-stream",
      name: "event-stream",
      layer: "Data",
      bandLayer: "Data",
      fileCount: 11,
      path: "src/event-stream",
    },
    {
      id: "legacy-tax-helper",
      name: "legacy-tax-helper",
      layer: "Unassigned",
      bandLayer: "Data",
      fileCount: 4,
      path: "src/legacy-tax-helper",
      inferred: true,
    },
  ],
  edges: [
    { id: "e1", from: "checkout-web", to: "checkout-api", type: "IMPORTS", confidence: "verified", count: 4 },
    { id: "e2", from: "checkout-web", to: "graphql-router", type: "IMPORTS", confidence: "verified", count: 3 },
    { id: "e3", from: "checkout-api", to: "billing-engine", type: "CALLS", confidence: "verified", count: 7 },
    { id: "e4", from: "graphql-router", to: "billing-engine", type: "CALLS", confidence: "verified", count: 5 },
    { id: "e5", from: "billing-engine", to: "auth-session", type: "IMPORTS", confidence: "verified", count: 2 },
    { id: "e6", from: "billing-engine", to: "ledger-postgres", type: "CALLS", confidence: "verified", count: 6 },
    { id: "e7", from: "billing-engine", to: "event-stream", type: "CALLS", confidence: "verified", count: 3 },
    { id: "e8", from: "billing-engine", to: "legacy-tax-helper", type: "REFERENCES", confidence: "inferred", count: 1 },
    { id: "e9", from: "webhook-worker", to: "event-stream", type: "CALLS", confidence: "verified", count: 2 },
  ],
  totals: { nodes: 9, edges: 9 },
  truncated: false,
};

export const STITCH_ARCH_FIXTURE_MODULE_DETAILS: Readonly<Record<string, ArchitectureModuleDetailResponse>> = {
  "billing-engine": {
    id: "billing-engine",
    name: "billing-engine",
    layer: "Service",
    summary: "Core invoicing, tax rules, and ledger reconciliation service (34 files).",
    fileCount: 34,
    path: "src/billing",
    usedBy: [
      { id: "checkout-api", name: "checkout-api" },
      { id: "graphql-router", name: "graphql-router" },
    ],
    dependsOn: [
      { id: "ledger-postgres", name: "ledger-postgres", confidence: "verified" },
      { id: "event-stream", name: "event-stream", confidence: "verified" },
      { id: "auth-session", name: "auth-session", confidence: "verified" },
      { id: "legacy-tax-helper", name: "legacy-tax-helper", confidence: "inferred" },
    ],
    evidence: {
      path: "src/billing/invoice.ts",
      line: 42,
      snippet: [
        { n: 41, text: "const invoice = await buildInvoice(order);" },
        { n: 42, text: "const entry = await ledger.createEntry(invoice);", active: true },
        { n: 43, text: "await events.publish('invoice.created', entry);" },
      ],
    },
  },
};

export const STITCH_ARCH_FIXTURE_EDGE_DETAILS: Readonly<Record<string, ArchitectureEdgeDetailResponse>> = {
  e6: {
    id: "e6",
    from: { id: "billing-engine", name: "billing-engine" },
    to: { id: "ledger-postgres", name: "ledger-postgres" },
    type: "CALLS",
    confidence: "verified",
    count: 6,
    evidence: [
      {
        path: "src/billing/invoice.ts",
        startLine: 42,
        endLine: 42,
        snippet: [
          { n: 41, text: "const invoice = await buildInvoice(order);" },
          { n: 42, text: "const entry = await ledger.createEntry(invoice);", active: true },
          { n: 43, text: "await events.publish('invoice.created', entry);" },
        ],
      },
    ],
  },
  e8: {
    id: "e8",
    from: { id: "billing-engine", name: "billing-engine" },
    to: { id: "legacy-tax-helper", name: "legacy-tax-helper" },
    type: "REFERENCES",
    confidence: "inferred",
    count: 1,
    evidence: [
      {
        path: "src/billing/tax.ts",
        startLine: 18,
        endLine: 18,
        snippet: [
          { n: 17, text: "// Fallback to legacy tax calculation" },
          { n: 18, text: "const tax = legacyTaxHelper.compute(order);", active: true },
        ],
      },
    ],
  },
};
