import { notFound } from "next/navigation";
import { connection } from "next/server";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsMembersPage } from "@/components/settings/settings-members-page";
import { createMembersFixture } from "@/lib/settings/members-fixture";
import { can, type SettingsRole } from "@/lib/settings/permissions";

const overpass = localFont({ src: "../../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

interface PreviewProps { searchParams: Promise<{ role?: string }> }

export default function MembersSettingsPreviewPage({ searchParams }: PreviewProps) {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Members preview…</main>}><MembersSettingsPreviewContent searchParams={searchParams} /></Suspense></div>;
}

async function MembersSettingsPreviewContent({ searchParams }: PreviewProps) {
  const params = await searchParams;
  await connection();
  const requestedRole = params.role?.toUpperCase();
  const role: SettingsRole = requestedRole === "ADMIN" || requestedRole === "MEMBER" ? requestedRole : "OWNER";
  const fixture = createMembersFixture();
  const isMember = role === "MEMBER";
  const data = {
    ...fixture,
    workspace: { ...fixture.workspace, role },
    members: fixture.members.map((member) => ({ ...member, email: isMember ? null : member.email })),
    invitations: fixture.invitations.map((invitation) => ({ ...invitation, email: isMember ? null : invitation.email })),
    canManageInvitations: can(role, "MANAGE_INVITATIONS"),
    canManageRoles: can(role, "MANAGE_MEMBER_ROLES"),
    canRemoveMembers: can(role, "REMOVE_MEMBERS"),
    canTransferOwnership: can(role, "TRANSFER_OWNERSHIP"),
  };
  const repositories = [
    { id: "repo-checkout-gateway", owner: "acme", name: "checkout-gateway", fullName: "acme/checkout-gateway", branch: "main", commit: "c91e4a2", files: 248 },
    { id: "repo-acme-platform", owner: "acme", name: "acme-platform", fullName: "acme/acme-platform", branch: "main", commit: "a4f9c21", files: 412 },
    { id: "repo-billing-core", owner: "acme", name: "billing-core", fullName: "acme/billing-core", branch: "main", commit: "8d31e09", files: 1890 },
  ];
  const workspaces = [{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role }];
  return <SettingsMembersPage data={data} repositories={repositories} workspaces={workspaces} />;
}
