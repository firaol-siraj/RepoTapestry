export type GitHubSettingsConnectionState =
  | "CONNECTED"
  | "NOT_CONNECTED"
  | "NEEDS_RECONNECTION";

export interface GitHubSettingsRepository {
  readonly id: string;
  readonly fullName: string;
  readonly visibility: "PUBLIC" | "PRIVATE" | "INTERNAL";
  readonly defaultBranch: string;
  readonly indexingStatus: "PENDING" | "INDEXING" | "READY" | "FAILED";
  readonly indexingProgressPercent: number | null;
  readonly isOutOfDate: boolean;
}

export interface GitHubSettingsData {
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly role: "OWNER" | "ADMIN" | "MEMBER";
    readonly updatedAt: string;
  };
  readonly connection: {
    readonly configured: boolean;
    readonly state: GitHubSettingsConnectionState;
    readonly login: string | null;
    readonly connectedAt: string | null;
    readonly lastSyncedAt: string | null;
    readonly scopes: readonly string[];
    readonly authorizedAppUrl: string | null;
    readonly repositoryAccessMessage: string | null;
    readonly pendingDisconnect: {
      readonly deleteAfter: string;
    } | null;
  };
  readonly repositories: {
    /** Initial rows (five, matching the compact table state). */
    readonly items: readonly GitHubSettingsRepository[];
    /** All readable rows when there are at most 100; null for server pagination. */
    readonly allItems: readonly GitHubSettingsRepository[] | null;
    readonly totalCount: number;
    readonly indexedCount: number;
    readonly nextCursor: string | null;
  };
  readonly permissions: {
    readonly canReconnect: boolean;
    readonly canDisconnect: boolean;
    readonly broaderThanReadOnly: boolean;
  };
}

const fixtureRepositories: readonly GitHubSettingsRepository[] = [
  { id: "repo-platform", fullName: "acme/acme-platform", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-billing", fullName: "acme/billing-core", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "INDEXING", indexingProgressPercent: 68, isOutOfDate: false },
  { id: "repo-checkout", fullName: "acme/checkout-gateway", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-ledger", fullName: "acme/ledger-worker", visibility: "PRIVATE", defaultBranch: "release/v2", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: true },
  { id: "repo-tokens", fullName: "acme/design-tokens", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-web", fullName: "acme/checkout-web", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-auth", fullName: "acme/auth-service", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "PENDING", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-api", fullName: "acme/checkout-api", visibility: "PRIVATE", defaultBranch: "main", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-events", fullName: "acme/event-stream", visibility: "INTERNAL", defaultBranch: "main", indexingStatus: "READY", indexingProgressPercent: null, isOutOfDate: false },
  { id: "repo-legacy", fullName: "acme/legacy-tax", visibility: "PUBLIC", defaultBranch: "main", indexingStatus: "FAILED", indexingProgressPercent: null, isOutOfDate: false },
];

const fixtureLastSyncedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();

export const GITHUB_SETTINGS_FIXTURE: GitHubSettingsData = {
  workspace: {
    id: "preview-workspace",
    name: "Acme Engineering",
    slug: "acme-eng",
    role: "OWNER",
    updatedAt: "2026-12-14T18:38:00.000Z",
  },
  connection: {
    configured: true,
    state: "CONNECTED",
    login: "mayalin",
    connectedAt: "2026-11-03T09:00:00.000Z",
    lastSyncedAt: fixtureLastSyncedAt,
    scopes: ["read:user", "user:email"],
    authorizedAppUrl: null,
    repositoryAccessMessage: null,
    pendingDisconnect: null,
  },
  repositories: {
    items: fixtureRepositories.slice(0, 5),
    allItems: fixtureRepositories,
    totalCount: 10,
    indexedCount: 4,
    nextCursor: null,
  },
  permissions: {
    canReconnect: true,
    canDisconnect: true,
    broaderThanReadOnly: false,
  },
};
