import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { InvestigationsDashboard } from "@/components/investigations/investigations-dashboard";
import type { DashboardSearchRepository } from "@/components/dashboard/dashboard-header";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { isAiProviderConfigured } from "@/lib/ai/provider";
import { requireAuth } from "@/lib/auth-session";
import {
  getInvestigationReportForUser,
  listInvestigationsForUser,
} from "@/lib/services/investigation-pipeline-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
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
  title: "Investigation Report | RepoTapestry",
  description: "Evidence-grounded AI investigation report.",
};

interface InvestigationDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cite?: string; step?: string }>;
}

async function AuthenticatedInvestigationDetail({
  params,
  searchParams,
}: InvestigationDetailPageProps) {
  const [session, routeParams, queryParams] = await Promise.all([
    requireAuth("/sign-in"),
    params,
    searchParams,
  ]);

  let report;
  try {
    report = await getInvestigationReportForUser(session.user.id, routeParams.id);
  } catch {
    notFound();
  }

  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: workspace.role,
  }));
  const selectedWorkspace =
    workspaces.find((w) => w.id === report.workspaceId) ?? workspaces[0] ?? null;

  const [repos, history] = await Promise.all([
    selectedWorkspace
      ? listRepositoriesForWorkspace(session.user.id, selectedWorkspace.id)
      : Promise.resolve([]),
    listInvestigationsForUser(session.user.id, { workspaceId: report.workspaceId }),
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
      key={report.id}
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
      initialReport={report}
      initialHistory={history}
      aiConfigured={isAiProviderConfigured()}
      aiEnabled={selectedWorkspace?.aiInvestigationsEnabled ?? true}
      initialCiteIndex={
        queryParams.cite ? Number.parseInt(queryParams.cite, 10) || undefined : undefined
      }
      initialStepId={queryParams.step}
    />
  );
}

export default function InvestigationDetailPage({
  params,
  searchParams,
}: InvestigationDetailPageProps) {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#F7F7FA]" />}>
      <AuthenticatedInvestigationDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
