import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { InvestigationsDashboard } from "@/components/investigations/investigations-dashboard";
import type { DashboardSearchRepository } from "@/components/dashboard/dashboard-header";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { isAiProviderConfigured } from "@/lib/ai/provider";
import { requireAuth } from "@/lib/auth-session";
import { listInvestigationsForUser } from "@/lib/services/investigation-pipeline-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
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
  title: "AI Investigations | RepoTapestry",
  description: "Ask evidence-grounded questions about indexed repositories.",
};

interface InvestigationsPageProps {
  searchParams: Promise<{ workspace?: string; repo?: string; q?: string }>;
}

function InvestigationsSkeleton() {
  return (
    <div className="min-h-screen bg-[#F7F7FA]">
      <div className="hidden h-screen w-16 border-r border-[#E5E3EE] bg-[#F0EFF6] lg:block" />
      <div className="lg:pl-16">
        <div className="h-[52px] border-b border-[#E5E3EE] bg-white" />
        <div className="mx-auto grid max-w-[1440px] gap-4 p-4 lg:grid-cols-[58fr_42fr] lg:px-8">
          <div className="h-[580px] animate-pulse rounded-[8px] border border-[#E5E3EE] bg-white" />
          <div className="h-[580px] animate-pulse rounded-[8px] border border-[#E5E3EE] bg-white" />
        </div>
      </div>
    </div>
  );
}

async function AuthenticatedInvestigationsContent({ searchParams }: InvestigationsPageProps) {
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

  const [repos, history] = await Promise.all([
    selectedWorkspace
      ? listRepositoriesForWorkspace(session.user.id, selectedWorkspace.id)
      : Promise.resolve([]),
    listInvestigationsForUser(session.user.id, {
      workspaceId: selectedWorkspace?.id,
    }),
  ]);

  const searchRepositories: DashboardSearchRepository[] = repos.map((r) => ({
    id: r.id,
    owner: r.owner,
    name: r.name,
    fullName: r.fullName,
    branch: r.defaultBranch,
    commit: null,
    files: null,
    aiExcluded: r.aiExcluded,
  }));

  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  return (
    <InvestigationsDashboard
      key={selectedWorkspace?.id ?? "none"}
      user={{
        name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
        email: session.user.email,
      }}
      workspaces={workspaceLinks}
      workspaceName={selectedWorkspace?.slug ?? "acme-eng"}
      workspaceId={selectedWorkspace?.id}
      repositories={searchRepositories}
      fontClassName={fontClassName}
      useFixture={false}
      initialHistory={history}
      initialNewMode
      aiConfigured={isAiProviderConfigured()}
      aiEnabled={selectedWorkspace?.aiInvestigationsEnabled ?? true}
      initialRepoFullName={params.repo ?? undefined}
      initialComposerPrompt={params.q ?? ""}
    />
  );
}

export default function InvestigationsPage({ searchParams }: InvestigationsPageProps) {
  return (
    <Suspense fallback={<InvestigationsSkeleton />}>
      <AuthenticatedInvestigationsContent searchParams={searchParams} />
    </Suspense>
  );
}
