import type { Metadata } from "next";
import localFont from "next/font/local";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SettingsGeneralPage } from "@/components/settings/settings-general-page";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { requireAuth } from "@/lib/auth-session";
import { getWorkspaceGeneralSettings } from "@/lib/services/workspace-settings-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({
  src: "../../fonts/Overpass-latin.woff2",
  weight: "400 700",
  variable: "--font-overpass",
  display: "swap",
});
const commissioner = localFont({
  src: "../../fonts/Commissioner-latin.woff2",
  weight: "400 700",
  variable: "--font-commissioner",
  display: "swap",
});
const redHatMono = localFont({
  src: "../../fonts/RedHatMono-latin.woff2",
  weight: "400 700",
  variable: "--font-red-hat-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "General Settings | RepoTapestry",
  description: "Manage workspace identity and preferences.",
};

interface SettingsPageProps {
  searchParams: Promise<{ workspace?: string }>;
}

export default function WorkspaceGeneralSettingsPage({
  searchParams,
}: SettingsPageProps) {
  return (
    <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}>
      <Suspense fallback={<SettingsPageLoading />}>
        <SettingsPageContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function SettingsPageContent({
  searchParams,
}: SettingsPageProps) {
  const [session, params] = await Promise.all([requireAuth("/sign-in"), searchParams]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspaceId = params.workspace?.trim() || workspaces[0]?.id;
  if (!workspaceId || !workspaces.some((workspace) => workspace.id === workspaceId)) {
    notFound();
  }

  const data = await getWorkspaceGeneralSettings(session.user.id, workspaceId);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: workspace.role,
  }));

  return (
    <SettingsGeneralPage
      data={data}
      mode="live"
      previewHref={`/dashboard/settings?workspace=${encodeURIComponent(workspaceId)}`}
      viewer={{
        name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
        email: session.user.email,
      }}
      workspaces={workspaceLinks}
    />
  );
}

function SettingsPageLoading() {
  return (
    <main className="flex min-h-[calc(100svh-56px)] items-center justify-center bg-settings-bg text-sm text-settings-muted">
      <p role="status" aria-live="polite">Loading workspace settings…</p>
    </main>
  );
}
