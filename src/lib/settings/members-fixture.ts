import type { SettingsRole } from "@/lib/settings/permissions";

export type MembersDirectoryRole = "OWNER" | "ADMIN" | "MEMBER";
export type InvitationStatus = "PENDING" | "EXPIRED" | "REVOKED";

export interface SettingsMemberRow {
  id: string;
  userId: string;
  name: string;
  email: string | null;
  role: MembersDirectoryRole;
  joinedAt: string;
  lastActiveAt: string | null;
  avatarUrl: string | null;
}

export interface SettingsInvitationRow {
  id: string;
  email: string | null;
  role: Exclude<MembersDirectoryRole, "OWNER">;
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
}

export interface SettingsMembersData {
  workspace: {
    id: string;
    name: string;
    slug: string;
    role: SettingsRole;
  };
  viewer: {
    userId: string;
    name: string;
    email: string;
  };
  members: SettingsMemberRow[];
  memberCount: number;
  invitations: SettingsInvitationRow[];
  pendingInvitationCount: number;
  canManageInvitations: boolean;
  canManageRoles: boolean;
  canRemoveMembers: boolean;
  canTransferOwnership: boolean;
  emailConfigured: boolean;
}

export function createMembersFixture(now = new Date()): SettingsMembersData {
  const ago = (milliseconds: number) => new Date(now.getTime() - milliseconds).toISOString();
  const joined = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).toISOString();

  return {
    workspace: {
      id: "workspace-acme-eng",
      name: "Acme Engineering",
      slug: "acme-eng",
      role: "OWNER",
    },
    viewer: {
      userId: "user-maya-lin",
      name: "Maya Lin",
      email: "maya@acme.dev",
    },
    members: [
      { id: "member-maya", userId: "user-maya-lin", name: "Maya Lin", email: "maya@acme.dev", role: "OWNER", joinedAt: joined(2025, 3, 18), lastActiveAt: ago(45_000), avatarUrl: null },
      { id: "member-devon", userId: "user-devon-brooks", name: "Devon Brooks", email: "devon@acme.dev", role: "ADMIN", joinedAt: joined(2025, 6, 12), lastActiveAt: ago(2 * 60 * 60 * 1_000), avatarUrl: null },
      { id: "member-priya", userId: "user-priya-nair", name: "Priya Nair", email: "priya@acme.dev", role: "ADMIN", joinedAt: joined(2025, 7, 2), lastActiveAt: ago(24 * 60 * 60 * 1_000), avatarUrl: null },
      { id: "member-samira", userId: "user-samira-haddad", name: "Samira Haddad", email: "samira@acme.dev", role: "MEMBER", joinedAt: joined(2025, 9, 20), lastActiveAt: ago(4 * 60 * 60 * 1_000), avatarUrl: null },
      { id: "member-lucas", userId: "user-lucas-meyer", name: "Lucas Meyer", email: "lucas@acme.dev", role: "MEMBER", joinedAt: joined(2025, 10, 6), lastActiveAt: ago(3 * 24 * 60 * 60 * 1_000), avatarUrl: null },
      { id: "member-kenji", userId: "user-kenji-sato", name: "Kenji Sato", email: "kenji@acme.dev", role: "MEMBER", joinedAt: joined(2026, 11, 18), lastActiveAt: null, avatarUrl: null },
      { id: "member-elena", userId: "user-elena-rostova", name: "Elena Rostova", email: "elena@acme.dev", role: "MEMBER", joinedAt: joined(2026, 11, 4), lastActiveAt: null, avatarUrl: null },
    ],
    memberCount: 7,
    invitations: [
      { id: "invite-1", email: "alex@acme.dev", role: "MEMBER", status: "PENDING", createdAt: ago(24 * 60 * 60 * 1_000), expiresAt: new Date(now.getTime() + 6 * 24 * 60 * 60 * 1_000).toISOString() },
      { id: "invite-2", email: "jordan@acme.dev", role: "ADMIN", status: "PENDING", createdAt: ago(48 * 60 * 60 * 1_000), expiresAt: new Date(now.getTime() + 5 * 24 * 60 * 60 * 1_000).toISOString() },
      { id: "invite-3", email: "sam.lee@acme.dev", role: "MEMBER", status: "EXPIRED", createdAt: ago(9 * 24 * 60 * 60 * 1_000), expiresAt: ago(2 * 24 * 60 * 60 * 1_000) },
      { id: "invite-4", email: "taylor@acme.dev", role: "MEMBER", status: "REVOKED", createdAt: ago(12 * 24 * 60 * 60 * 1_000), expiresAt: ago(5 * 24 * 60 * 60 * 1_000) },
    ],
    pendingInvitationCount: 2,
    canManageInvitations: true,
    canManageRoles: true,
    canRemoveMembers: true,
    canTransferOwnership: true,
    emailConfigured: false,
  };
}
