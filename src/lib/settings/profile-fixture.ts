import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";

export interface ProfilePreferencesData {
  readonly name: string;
  readonly email: string;
  readonly githubConnected: boolean;
  readonly emailDeliveryAvailable: boolean;
  readonly passwordEnabled: boolean;
  readonly workspaces: readonly DashboardWorkspaceLink[];
}

export function createProfilePreferencesFixture(): ProfilePreferencesData {
  return {
    name: "Maya Lin",
    email: "maya.lin@example.com",
    githubConnected: true,
    emailDeliveryAvailable: true,
    passwordEnabled: true,
    workspaces: [{ id: "workspace-acme-eng", name: "Acme Engineering", slug: "acme-eng", role: "OWNER" }],
  };
}
