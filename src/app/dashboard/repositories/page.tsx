import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { RepositoriesDashboard } from "@/components/repositories/repositories-dashboard";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { requireAuth } from "@/lib/auth-session";
import { isServiceError } from "@/lib/services/errors";
import { getRepositoryOverviewForUser } from "@/lib/services/repository-overview-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Repositories | RepoTapestry",
  description: "Browse indexed repositories, graph status, and saved investigations.",
};

interface RepositoriesPageProps {
  searchParams: Promise<{ workspace?: string }>;
}

function RepositoriesPageSkeleton() {
  return (
    <div className="min-h-screen bg-[#f7f7fa] text-[#5d5c70]">
      <div className="hidden h-screen w-[300px] border-r border-[#e1e0eb] bg-[#f0eff6] lg:block" />
      <div className="lg:pl-[300px]">
        <div className="h-[66px] border-b border-[#e4e3ed] bg-white" />
        <div className="mx-auto max-w-[1500px] px-4 py-8 sm:px-7 xl:px-12">
          <div className="h-10 w-56 animate-pulse rounded-lg bg-[#ecebf3]" />
          <div className="mt-3 h-4 w-80 max-w-full animate-pulse rounded bg-[#ecebf3]" />
          <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1.85fr)_minmax(340px,1fr)]">
            <div className="h-[520px] animate-pulse rounded-2xl border border-[#e5e3ee] bg-white" />
            <div className="h-[420px] animate-pulse rounded-2xl border border-[#e5e3ee] bg-white" />
          </div>
        </div>
      </div>
    </div>
  );
}

async function AuthenticatedRepositoriesContent({ searchParams }: RepositoriesPageProps) {
  const [session, params] = await Promise.all([
    requireAuth("/sign-in"),
    searchParams,
  ]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: workspace.role,
  }));
  const requestedWorkspaceId = params.workspace?.trim() || null;
  const selectedWorkspace = requestedWorkspaceId
    ? workspaces.find((workspace) => workspace.id === requestedWorkspaceId) ?? null
    : workspaces[0] ?? null;

  let overview = null;
  let loadError: string | null = null;
  if (!workspaces.length) {
    loadError = null;
  } else if (requestedWorkspaceId && !selectedWorkspace) {
    loadError = "That workspace is not available on this account.";
  } else if (selectedWorkspace) {
    try {
      overview = await getRepositoryOverviewForUser(session.user.id, selectedWorkspace.id);
    } catch (error) {
      loadError = isServiceError(error) ? error.message : "Unable to load repositories for this workspace.";
    }
  }

  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  return (
    <RepositoriesDashboard
      key={selectedWorkspace?.id ?? "none"}
      user={{
        name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
        email: session.user.email,
      }}
      workspaces={workspaceLinks}
      workspace={overview?.workspace ?? (selectedWorkspace ? {
        id: selectedWorkspace.id,
        name: selectedWorkspace.name,
        slug: selectedWorkspace.slug,
        role: selectedWorkspace.role,
      } : null)}
      initialRepositories={overview?.repositories ?? []}
      fontClassName={fontClassName}
      loadError={loadError}
    />
  );
}

export default function RepositoriesPage({ searchParams }: RepositoriesPageProps) {
  return (
    <Suspense fallback={<RepositoriesPageSkeleton />}>
      <AuthenticatedRepositoriesContent searchParams={searchParams} />
    </Suspense>
  );
}
