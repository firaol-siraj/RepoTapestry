import type { Metadata } from "next";
import localFont from "next/font/local";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SettingsAIDataPage } from "@/components/settings/settings-ai-data-page";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { requireAuth } from "@/lib/auth-session";
import { getWorkspaceAIDataSettings } from "@/lib/services/ai-data-settings-service";
import { getWorkspaceGeneralSettings } from "@/lib/services/workspace-settings-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "AI & Data Settings | RepoTapestry",
  description: "Manage AI Investigations access and data processing for your workspace.",
};

interface PageProps {
  searchParams: Promise<{ workspace?: string }>;
}

export default function AIDataSettingsPage({ searchParams }: PageProps) {
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-[calc(100svh-56px)] items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading AI &amp; Data settings…</main>}><AIDataSettingsContent searchParams={searchParams} /></Suspense></div>;
}

async function AIDataSettingsContent({ searchParams }: PageProps) {
  const [session, params] = await Promise.all([requireAuth("/sign-in"), searchParams]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspaceId = params.workspace?.trim() || workspaces[0]?.id;
  if (!workspaceId || !workspaces.some((workspace) => workspace.id === workspaceId)) notFound();
  const [data, general] = await Promise.all([
    getWorkspaceAIDataSettings(session.user.id, workspaceId),
    getWorkspaceGeneralSettings(session.user.id, workspaceId),
  ]);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, slug: workspace.slug, role: workspace.role }));
  return <SettingsAIDataPage
    data={data}
    mode="live"
    viewer={{ name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer", email: session.user.email }}
    workspaces={workspaceLinks}
    repositories={general.repositories}
  />;
}
