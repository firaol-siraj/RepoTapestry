import type { Metadata } from "next";
import localFont from "next/font/local";
import Link from "next/link";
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
  const requestedWorkspaceId = params.workspace?.trim();
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === requestedWorkspaceId) ?? workspaces[0];
  if (!selectedWorkspace) {
    return (
      <main className="flex min-h-[calc(100svh-56px)] items-center justify-center bg-settings-canvas px-6 py-12 text-settings-ink">
        <section className="w-full max-w-xl rounded-2xl border border-settings-outline bg-settings-surface p-8 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-[0.1em] text-settings-accent">Settings</p>
          <h1 className="mt-3 font-headline text-2xl font-semibold tracking-tight">Create or join a workspace</h1>
          <p className="mt-3 text-sm leading-6 text-settings-muted">
            General settings belong to a workspace. This account does not have access to one yet, so there are no settings to show.
          </p>
          <Link
            href="/workspaces"
            className="mt-6 inline-flex items-center justify-center rounded-md bg-settings-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-settings-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-settings-accent focus-visible:ring-offset-2"
          >
            Manage workspaces
          </Link>
        </section>
      </main>
    );
  }
  const workspaceId = selectedWorkspace.id;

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
