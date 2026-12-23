import type { SettingsRole } from "@/lib/settings/permissions";

export interface IndexingSettingsData {
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly role: SettingsRole;
    readonly updatedAt: string;
  };
  readonly settings: {
    readonly autoIndexOnNewCommit: boolean;
    readonly skipBuiltIns: boolean;
    readonly exclusionPatterns: string;
    readonly historyRetentionDays: 30 | 90 | 180 | 365;
  };
  readonly repositories: {
    readonly readableCount: number;
    readonly items: readonly { readonly id: string; readonly fullName: string }[];
    readonly defaultsCount: number;
    readonly customNames: readonly string[];
    readonly failedNames: readonly string[];
    readonly failedCount: number;
    readonly unassignedSyncCount: number;
  };
  readonly status: {
    readonly reindex: null | {
      readonly batchId: string;
      readonly total: number;
      readonly completed: number;
      readonly failed: number;
      readonly inProgress: number;
    };
  };
  readonly permissions: { readonly canEdit: boolean; readonly canReindex: boolean };
}

export const INDEXING_SETTINGS_FIXTURE: IndexingSettingsData = {
  workspace: {
    id: "ws_01JPM8K4R9V2X7Q",
    name: "Acme Engineering",
    slug: "acme-eng",
    role: "OWNER",
    updatedAt: "2026-12-17T10:00:00.000Z",
  },
  settings: {
    autoIndexOnNewCommit: true,
    skipBuiltIns: true,
    exclusionPatterns: "# Generated snapshots and test fixtures\n**/__snapshots__/**\n*.generated.ts\nfixtures/large/**",
    historyRetentionDays: 90,
  },
  repositories: {
    readableCount: 10,
    items: [
      { id: "repo_acme_platform", fullName: "acme/acme-platform" },
      { id: "repo_billing_core", fullName: "acme/billing-core" },
      { id: "repo_checkout_gateway", fullName: "acme/checkout-gateway" },
    ],
    defaultsCount: 8,
    customNames: ["acme/ledger-worker", "acme/monorepo-core"],
    failedNames: ["acme/billing-core"],
    failedCount: 1,
    unassignedSyncCount: 0,
  },
  status: { reindex: null },
  permissions: { canEdit: true, canReindex: true },
};
