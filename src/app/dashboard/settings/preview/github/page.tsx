import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsGitHubPage } from "@/components/settings/settings-github-page";
import { GITHUB_SETTINGS_FIXTURE } from "@/lib/settings/github-fixture";
import { can, type SettingsRole } from "@/lib/settings/permissions";

const overpass = localFont({ src: "../../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

interface PreviewProps { searchParams: Promise<{ role?: string }> }

export default function GitHubSettingsPreviewPage({ searchParams }: PreviewProps) {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading GitHub settings preview…</main>}><GitHubSettingsPreviewContent searchParams={searchParams} /></Suspense></div>;
}

async function GitHubSettingsPreviewContent({ searchParams }: PreviewProps) {
  const params = await searchParams;
  const requestedRole = params.role?.toUpperCase();
  const role: SettingsRole = requestedRole === "ADMIN" || requestedRole === "MEMBER" ? requestedRole : "OWNER";
  const data = {
    ...GITHUB_SETTINGS_FIXTURE,
    workspace: { ...GITHUB_SETTINGS_FIXTURE.workspace, role },
    permissions: {
      ...GITHUB_SETTINGS_FIXTURE.permissions,
      canDisconnect: can(role, "DISCONNECT_WORKSPACE_GITHUB"),
    },
  };
  return <SettingsGitHubPage data={data} workspaces={[{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role }]} />;
}
