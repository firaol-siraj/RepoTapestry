import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import {
  AddRepositoryClient,
  type AddRepositoryExistingRepo,
  type GitHubConnectionOverview,
} from "@/components/repositories/add-repository-client";
import { requireAuth } from "@/lib/auth-session";
import { getAuthenticatedGitHubUser } from "@/lib/integrations/github-client";
import { prisma } from "@/lib/prisma";
import {
  getGitHubAccessTokenForUser,
  getGitHubConnectionStatus,
} from "@/lib/services/github-integration-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({
  src: "../../../fonts/Overpass-latin.woff2",
  weight: "400 700",
  variable: "--font-overpass",
  display: "swap",
});
const commissioner = localFont({
  src: "../../../fonts/Commissioner-latin.woff2",
  weight: "400 700",
  variable: "--font-commissioner",
  display: "swap",
});
const redHatMono = localFont({
  src: "../../../fonts/RedHatMono-latin.woff2",
  weight: "400 700",
  variable: "--font-red-hat-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Add repository | RepoTapestry",
  description: "Connect a public GitHub repository to explore its architecture, dependencies, and evolution.",
};

interface AddRepositoryPageProps {
  searchParams: Promise<{ workspace?: string }>;
}

function AddRepositoryPageSkeleton() {
  return (
    <div className="min-h-screen bg-[#f7f7fa] text-[#5d5c70]">
      <div className="hidden h-screen w-[300px] border-r border-[#e1e0eb] bg-[#f0eff6] lg:block" />
      <div className="lg:pl-[300px]">
        <div className="h-[52px] border-b border-[#e4e3ed] bg-white" />
        <div className="mx-auto max-w-[880px] px-4 py-8 sm:px-6 lg:px-8">
          <div className="h-7 w-44 animate-pulse rounded-lg bg-[#ecebf3]" />
          <div className="mt-2 h-4 w-96 max-w-full animate-pulse rounded bg-[#ecebf3]" />
          <div className="mt-6 h-16 animate-pulse rounded-xl border border-[#e5e3ee] bg-white" />
          <div className="mt-6 h-64 animate-pulse rounded-xl border border-[#e5e3ee] bg-white" />
        </div>
      </div>
    </div>
  );
}

async function AuthenticatedAddRepositoryContent({
  searchParams,
}: AddRepositoryPageProps) {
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

  let loadError: string | null = null;
  if (requestedWorkspaceId && !selectedWorkspace) {
    loadError = "That workspace is not available on this account.";
  }

  const [existingRepositories, connectionStatus] = await Promise.all([
    selectedWorkspace
      ? prisma.repository.findMany({
          where: { workspaceId: selectedWorkspace.id },
          select: {
            id: true,
            owner: true,
            name: true,
            fullName: true,
            defaultBranch: true,
          },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve<AddRepositoryExistingRepo[]>([]),
    getGitHubConnectionStatus(session.user.id),
  ]);

  let login: string | null = null;
  let tokenValid = false;
  if (connectionStatus.connected) {
    try {
      const accessToken = await getGitHubAccessTokenForUser(session.user.id);
      tokenValid = true;
      const ghUser = await getAuthenticatedGitHubUser(accessToken);
      login = ghUser.login;
    } catch {
      // Keep page rendering cleanly; client fetch or reconnect prompt will surface details.
      login = null;
    }
  }

  const githubStatus: GitHubConnectionOverview = {
    configured: connectionStatus.configured,
    connected: connectionStatus.connected,
    login,
    tokenValid,
  };

  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  return (
    <AddRepositoryClient
      key={selectedWorkspace?.id ?? "none"}
      user={{
        name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
        email: session.user.email,
      }}
      workspaces={workspaceLinks}
      workspace={
        selectedWorkspace
          ? {
              id: selectedWorkspace.id,
              name: selectedWorkspace.name,
              slug: selectedWorkspace.slug,
              role: selectedWorkspace.role,
            }
          : null
      }
      existingRepositories={existingRepositories}
      githubStatus={githubStatus}
      fontClassName={fontClassName}
      loadError={loadError}
    />
  );
}

export default function AddRepositoryPage({
  searchParams,
}: AddRepositoryPageProps) {
  return (
    <Suspense fallback={<AddRepositoryPageSkeleton />}>
      <AuthenticatedAddRepositoryContent searchParams={searchParams} />
    </Suspense>
  );
}
