import type { SettingsRole } from "@/lib/settings/permissions";

export interface AIDataSettingsData {
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly role: SettingsRole;
    readonly updatedAt: string;
  };
  readonly aiInvestigationsEnabled: boolean;
  readonly savedInvestigationCount: number;
  readonly excludedRepositories: {
    readonly totalCount: number;
    readonly visibleNames: readonly string[];
    readonly hiddenCount: number;
  };
  readonly workspacePatternsConfigured: boolean;
  readonly indexingExclusions: { readonly skipBuiltIns: boolean };
  readonly provider: {
    readonly name: string;
    readonly configured: boolean;
    readonly termsVerified: boolean;
    readonly privacyTermsUrl: string | null;
  };
  readonly permissions: {
    readonly canEdit: boolean;
    readonly canDelete: boolean;
  };
}

export const AI_DATA_FIXTURE: AIDataSettingsData = {
  workspace: {
    id: "ws_01JPM8K4R9V2X7Q",
    name: "Acme Engineering",
    slug: "acme-eng",
    role: "OWNER",
    updatedAt: "2026-12-17T10:00:00.000Z",
  },
  aiInvestigationsEnabled: true,
  savedInvestigationCount: 24,
  excludedRepositories: {
    totalCount: 1,
    visibleNames: ["acme/payroll-service"],
    hiddenCount: 0,
  },
  workspacePatternsConfigured: true,
  indexingExclusions: { skipBuiltIns: true },
  provider: {
    name: "Anthropic",
    configured: true,
    termsVerified: false,
    privacyTermsUrl: null,
  },
  permissions: { canEdit: true, canDelete: true },
};
