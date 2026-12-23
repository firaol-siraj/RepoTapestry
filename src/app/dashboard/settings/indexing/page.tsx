import type { Metadata } from "next";
import localFont from "next/font/local";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SettingsIndexingPage } from "@/components/settings/settings-indexing-page";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { requireAuth } from "@/lib/auth-session";
import { getWorkspaceIndexingSettings } from "@/lib/services/indexing-settings-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Indexing Settings | RepoTapestry",
  description: "Configure repository indexing, exclusions and history retention.",
};

interface PageProps { searchParams: Promise<{ workspace?: string }> }

export default function IndexingSettingsPage({ searchParams }: PageProps) {
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-[calc(100svh-56px)] items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Indexing settings…</main>}><IndexingSettingsContent searchParams={searchParams} /></Suspense></div>;
}

async function IndexingSettingsContent({ searchParams }: PageProps) {
  const [session, params] = await Promise.all([requireAuth("/sign-in"), searchParams]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspaceId = params.workspace?.trim() || workspaces[0]?.id;
  if (!workspaceId || !workspaces.some((workspace) => workspace.id === workspaceId)) notFound();
  const data = await getWorkspaceIndexingSettings(session.user.id, workspaceId);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, slug: workspace.slug, role: workspace.role }));
  return <SettingsIndexingPage data={data} mode="live" viewer={{ name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer", email: session.user.email }} workspaces={workspaceLinks} />;
}
