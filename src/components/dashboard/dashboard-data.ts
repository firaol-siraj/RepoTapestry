export type DashboardRepositoryStatus = "ready" | "indexing" | "out-of-date" | "failed" | "pending";

export interface DashboardRepository {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly branch: string;
  readonly branches: readonly string[];
  readonly commit: string | null;
  readonly files: number | null;
  readonly status: DashboardRepositoryStatus;
  readonly aiExcluded?: boolean;
  readonly progress?: number;
  readonly lastActivity: string;
}

export interface DashboardInvestigation {
  readonly id: string;
  readonly question: string;
  readonly repository: string;
  readonly commit: string;
  readonly evidenceCount: number;
  readonly lastActivity: string;
  readonly evidenceChanged?: boolean;
  readonly workspaceId?: string;
  readonly repositoryId?: string;
  readonly commitSha?: string | null;
}

export interface DashboardChange {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly time: string;
}

export interface DashboardNotification {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly time: string;
  readonly kind: "change" | "indexing" | "evidence";
}

export interface DashboardSymbolResult {
  readonly id: string;
  readonly name: string;
  readonly repositoryId: string;
  readonly repository: string;
  readonly location: string;
}

/**
 * Sample records are used only by explicit prototype/story previews. Production
 * dashboard routes receive account-scoped records from server services.
 */
export const DEMO_REPOSITORIES: readonly DashboardRepository[] = [
  {
    id: "acme-platform",
    owner: "acme",
    name: "acme-platform",
    fullName: "acme/acme-platform",
    branch: "main",
    branches: ["main", "release/v2"],
    commit: "a4f9c21",
    files: 412,
    status: "ready",
    lastActivity: "14m ago",
  },
  {
    id: "billing-core",
    owner: "acme",
    name: "billing-core",
    fullName: "acme/billing-core",
    branch: "main",
    branches: ["main", "release/v2"],
    commit: "8d31e09",
    files: 1890,
    status: "indexing",
    progress: 68,
    lastActivity: "2m ago",
  },
  {
    id: "checkout-gateway",
    owner: "acme",
    name: "checkout-gateway",
    fullName: "acme/checkout-gateway",
    branch: "main",
    branches: ["main", "release/v2"],
    commit: "c91e4a2",
    files: 248,
    status: "ready",
    lastActivity: "2h ago",
  },
  {
    id: "ledger-worker",
    owner: "acme",
    name: "ledger-worker",
    fullName: "acme/ledger-worker",
    branch: "release/v2",
    branches: ["release/v2", "main"],
    commit: "f02a89e",
    files: 176,
    status: "out-of-date",
    lastActivity: "3d ago",
  },
  {
    id: "design-tokens",
    owner: "acme",
    name: "design-tokens",
    fullName: "acme/design-tokens",
    branch: "main",
    branches: ["main", "release/v2"],
    commit: "5e18b40",
    files: 94,
    status: "ready",
    lastActivity: "1d ago",
  },
];

export const DEMO_INVESTIGATIONS: readonly DashboardInvestigation[] = [
  {
    id: "refund-ledger",
    question: "Where are refund ledger entries written?",
    repository: "acme/acme-platform",
    commit: "a4f9c21",
    evidenceCount: 6,
    lastActivity: "18m ago",
  },
  {
    id: "billing-dependencies",
    question: "What depends on billing-engine?",
    repository: "acme/billing-core",
    commit: "8d31e09",
    evidenceCount: 11,
    lastActivity: "2h ago",
  },
  {
    id: "failed-payments",
    question: "How does checkout handle failed payments?",
    repository: "acme/checkout-gateway",
    commit: "3b7c114",
    evidenceCount: 4,
    lastActivity: "Yesterday",
    evidenceChanged: true,
  },
];

export const DEMO_SYMBOL_RESULTS: readonly DashboardSymbolResult[] = [
  {
    id: "reconcile-failure",
    name: "reconcileFailure()",
    repositoryId: "checkout-gateway",
    repository: "acme/checkout-gateway",
    location: "api/checkout-gateway/src/webhook-handler.ts · L42",
  },
  {
    id: "process-refund",
    name: "processRefund()",
    repositoryId: "billing-core",
    repository: "acme/billing-core",
    location: "services/billing-engine/src/refund.ts · L108",
  },
  {
    id: "create-entry",
    name: "createEntry()",
    repositoryId: "acme-platform",
    repository: "acme/acme-platform",
    location: "data/ledger-postgres/src/ledger.ts · L27",
  },
];

export const DEMO_RECENT_CHANGES: readonly DashboardChange[] = [
  {
    id: "module-added",
    title: "Module added",
    detail: "refund-service in acme/acme-platform · a4f9c21",
    time: "14m ago",
  },
  {
    id: "dependency-changed",
    title: "Dependency changed",
    detail: "checkout-gateway → refund-service · c91e4a2",
    time: "2h ago",
  },
  {
    id: "repository-indexed",
    title: "Repository indexed",
    detail: "acme/acme-platform · 412 files, 1,840 symbols",
    time: "14m ago",
  },
];

export const DEMO_NOTIFICATIONS: readonly DashboardNotification[] = [
  {
    id: "evidence-changed",
    title: "Cited source changed",
    detail: "webhook-handler.ts changed in checkout-gateway.",
    time: "2m ago",
    kind: "evidence",
  },
  {
    id: "indexing-progress",
    title: "Indexing in progress",
    detail: "billing-core is 68% indexed.",
    time: "2m ago",
    kind: "indexing",
  },
  {
    id: "module-notice",
    title: "Architecture updated",
    detail: "refund-service was added to acme-platform.",
    time: "14m ago",
    kind: "change",
  },
];

export const DEMO_INDEXING_SUMMARY = {
  active: 1,
  ready: 3,
  indexing: 1,
  outOfDate: 1,
  repositoryLimit: 10,
  indexedCount: 4,
  activeRepositoryId: "billing-core",
  activeProgress: 68,
  filesParsed: 1284,
} as const;
