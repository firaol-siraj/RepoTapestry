import type { Metadata } from "next";
import localFont from "next/font/local";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SettingsGitHubPage } from "@/components/settings/settings-github-page";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { requireAuth } from "@/lib/auth-session";
import { getWorkspaceGitHubSettings } from "@/lib/services/github-settings-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "GitHub Settings | RepoTapestry",
  description: "Manage GitHub OAuth access and workspace repositories.",
};

interface PageProps { searchParams: Promise<{ workspace?: string }> }

export default function GitHubSettingsPage({ searchParams }: PageProps) {
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-[calc(100svh-56px)] items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading GitHub settings…</main>}><GitHubSettingsContent searchParams={searchParams} /></Suspense></div>;
}

async function GitHubSettingsContent({ searchParams }: PageProps) {
  const [session, params] = await Promise.all([requireAuth("/sign-in"), searchParams]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const requestedId = params.workspace?.trim();
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === requestedId) ?? workspaces[0];
  if (!selectedWorkspace) notFound();
  const data = await getWorkspaceGitHubSettings(session.user.id, selectedWorkspace.id);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map(({ id, name, slug, role }) => ({ id, name, slug, role }));
  return <SettingsGitHubPage data={data} mode="live" viewer={{ name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer", email: session.user.email }} workspaces={workspaceLinks} />;
}
