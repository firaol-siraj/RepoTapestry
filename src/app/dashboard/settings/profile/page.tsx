import type { Metadata } from "next";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsProfilePage } from "@/components/settings/settings-profile-page";
import { requireAuth } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { authEmailDeliveryAvailable } from "@/lib/services/invitation-email-service";
import { getGitHubConnectionStatus } from "@/lib/services/github-integration-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Profile & Preferences | RepoTapestry",
  description: "Manage your RepoTapestry profile and view supported preferences.",
};

export default function ProfilePreferencesSettingsPage() {
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Profile &amp; Preferences…</main>}><ProfilePreferencesContent /></Suspense></div>;
}

async function ProfilePreferencesContent() {
  const session = await requireAuth("/sign-in");
  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspace = workspaces[0] ?? null;
  const [github, workspaceRepositories, accounts] = await Promise.all([
    getGitHubConnectionStatus(session.user.id),
    workspace ? listRepositoriesForWorkspace(session.user.id, workspace.id) : Promise.resolve([]),
    prisma.account.findMany({ where: { userId: session.user.id }, select: { providerId: true } }),
  ]);
  const repositories = workspaceRepositories.map((repository) => ({ id: repository.id, fullName: repository.fullName }));

  return <SettingsProfilePage data={{
    name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
    email: session.user.email,
    githubConnected: github.connected,
    emailDeliveryAvailable: authEmailDeliveryAvailable(),
    passwordEnabled: accounts.some((account) => account.providerId === "credential"),
    workspaces: workspaces.map(({ id, name, slug, role }) => ({ id, name, slug, role })),
  }} mode="live" previewHref="/dashboard/settings/profile" repositories={repositories} />;
}
