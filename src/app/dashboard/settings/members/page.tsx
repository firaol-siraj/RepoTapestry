import type { Metadata } from "next";
import localFont from "next/font/local";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SettingsMembersPage } from "@/components/settings/settings-members-page";
import { requireAuth } from "@/lib/auth-session";
import { getMembersSettingsData } from "@/lib/services/workspace-members-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Members Settings | RepoTapestry",
  description: "Manage workspace members, roles and invitations.",
};

interface PageProps { searchParams: Promise<{ workspace?: string }> }

export default function MembersSettingsPage({ searchParams }: PageProps) {
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Members settings…</main>}><MembersSettingsContent searchParams={searchParams} /></Suspense></div>;
}

async function MembersSettingsContent({ searchParams }: PageProps) {
  const [session, params] = await Promise.all([requireAuth("/sign-in"), searchParams]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const requested = params.workspace?.trim();
  const workspace = workspaces.find((item) => item.id === requested) ?? workspaces[0];
  if (!workspace) notFound();
  const [data, workspaceRepositories] = await Promise.all([
    getMembersSettingsData(session.user.id, workspace.id),
    listRepositoriesForWorkspace(session.user.id, workspace.id),
  ]);
  const workspaceLinks = workspaces.map(({ id, name, slug, role }) => ({ id, name, slug, role }));
  const repositories = workspaceRepositories.map((repository) => ({
    id: repository.id,
    owner: repository.owner,
    name: repository.name,
    fullName: repository.fullName,
    branch: repository.defaultBranch,
    commit: repository.contentCommitSha ?? null,
    files: null,
  }));
  return <SettingsMembersPage data={data} mode="live" previewHref={`/dashboard/settings/members?workspace=${encodeURIComponent(workspace.id)}`} repositories={repositories} workspaces={workspaceLinks} />;
}
