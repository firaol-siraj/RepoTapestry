export type SettingsLandingPage =
  | "OVERVIEW"
  | "REPOSITORIES"
  | "CODE_SEARCH"
  | "ARCHITECTURE"
  | "EVOLUTION"
  | "INVESTIGATIONS";

export interface SettingsGeneralData {
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly description: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly iconUrl: string | null;
    readonly role: "OWNER" | "ADMIN" | "MEMBER";
    readonly owner: { readonly name: string; readonly handle: string };
  };
  readonly preferences: {
    readonly defaultLandingPage: SettingsLandingPage;
    readonly defaultRepositoryId: string | null;
  };
  readonly repositories: readonly {
    readonly id: string;
    readonly fullName: string;
  }[];
}

export const SETTINGS_GENERAL_FIXTURE: SettingsGeneralData = {
  workspace: {
    id: "ws_01JPM8K4R9V2X7Q",
    name: "Acme Engineering",
    slug: "acme-eng",
    description:
      "Core billing, ledger, and checkout platform services for Acme Engineering.",
    createdAt: "2025-03-18T00:00:00.000Z",
    updatedAt: "2025-03-18T00:00:00.000Z",
    iconUrl: null,
    role: "OWNER",
    owner: { name: "Maya Lin", handle: "mayalin" },
  },
  preferences: {
    defaultLandingPage: "OVERVIEW",
    defaultRepositoryId: "repo_acme_platform",
  },
  repositories: [
    { id: "repo_acme_platform", fullName: "acme/acme-platform" },
    { id: "repo_billing_core", fullName: "acme/billing-core" },
    { id: "repo_checkout_gateway", fullName: "acme/checkout-gateway" },
  ],
};
