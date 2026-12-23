import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { redirect } from "next/navigation";
import { DashboardOverview } from "@/components/dashboard/dashboard-overview";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import type { GitHubOAuthFeedback } from "@/components/integrations/github-connection-section";
import { requireAuth } from "@/lib/auth-session";
import { isAiProviderConfigured } from "@/lib/ai/provider";
import { mapGitHubOAuthError } from "@/lib/integrations/github-errors";
import { getGitHubConnectionStatus } from "@/lib/services/github-integration-service";
import { getRepositoryOverviewForUser } from "@/lib/services/repository-overview-service";
import { listInvestigationsForUser } from "@/lib/services/investigation-pipeline-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";
import type { DashboardInvestigation, DashboardNotification, DashboardRepository } from "@/components/dashboard/dashboard-data";

const overpass = localFont({ src: "../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Dashboard | RepoTapestry",
  description: "Explore repository health and evidence-backed codebase investigations.",
};

interface DashboardPageProps {
  searchParams: Promise<{
    github?: string;
    error?: string;
    repo?: string;
    file?: string;
    line?: string;
    workspace?: string;
  }>;
}

function relativeTime(value: string): string {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function buildGitHubFeedback(params: {
  github?: string;
  error?: string;
}): GitHubOAuthFeedback | null {
  if (params.error) {
    return { kind: "error", message: mapGitHubOAuthError(params.error) };
  }
  if (params.github === "error") {
    return { kind: "error", message: mapGitHubOAuthError(null) };
  }
  if (params.github === "connected") {
    return { kind: "success", message: "GitHub account connected." };
  }
  return null;
}

async function AuthenticatedDashboardContent({ searchParams }: DashboardPageProps) {
  const [session, params] = await Promise.all([
    requireAuth("/sign-in"),
    searchParams,
  ]);
  const [githubStatus, workspaces] = await Promise.all([
    getGitHubConnectionStatus(session.user.id),
    listWorkspacesForUser(session.user.id),
  ]);
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === params.workspace) ?? workspaces[0] ?? null;
  if (!selectedWorkspace) redirect("/workspaces");
  if (selectedWorkspace && selectedWorkspace.defaultLandingPage !== "OVERVIEW") {
    const landingPath = {
      REPOSITORIES: "/dashboard/repositories",
      CODE_SEARCH: "/dashboard/search",
      ARCHITECTURE: "/dashboard/architecture",
      EVOLUTION: "/dashboard/evolution",
      INVESTIGATIONS: "/dashboard/investigations",
    }[selectedWorkspace.defaultLandingPage];
    if (landingPath) {
      redirect(`${landingPath}?workspace=${encodeURIComponent(selectedWorkspace.id)}`);
    }
  }
  const [overview, investigationHistory] = await Promise.all([
    selectedWorkspace ? getRepositoryOverviewForUser(session.user.id, selectedWorkspace.id) : Promise.resolve(null),
    listInvestigationsForUser(session.user.id, { workspaceId: selectedWorkspace?.id }),
  ]);
  const repositories: DashboardRepository[] = (overview?.repositories ?? []).map((repository) => {
    const branch = repository.branch ?? repository.defaultBranch;
    const status: DashboardRepository["status"] = repository.indexingStatus === "INDEXING"
      ? "indexing"
      : repository.indexingStatus === "FAILED"
        ? "failed"
        : repository.indexingStatus === "PENDING"
          ? "pending"
          : repository.isOutOfDate
            ? "out-of-date"
            : "ready";
    return {
      id: repository.id,
      owner: repository.owner,
      name: repository.name,
      fullName: repository.fullName,
      branch,
      branches: [branch],
      commit: repository.commit,
      files: repository.indexedFileCount,
      status,
      aiExcluded: repository.aiExcluded,
      lastActivity: relativeTime(repository.activityAt),
    };
  });
  const investigations: DashboardInvestigation[] = investigationHistory.map((investigation) => ({
    id: investigation.id,
    workspaceId: investigation.workspaceId,
    repositoryId: investigation.repositoryId,
    commitSha: investigation.commit,
    question: investigation.question,
    repository: investigation.repo,
    commit: investigation.commit?.slice(0, 7) ?? "not indexed",
    evidenceCount: investigation.evidenceCount,
    lastActivity: relativeTime(investigation.updatedAt),
    evidenceChanged: investigation.evidenceChanged,
  }));
  const notifications: DashboardNotification[] = [
    ...investigations.filter((item) => item.evidenceChanged).slice(0, 3).map((item) => ({
      id: `evidence-${item.id}`,
      title: "Cited source changed",
      detail: `${item.question} · ${item.repository}`,
      time: item.lastActivity,
      kind: "evidence" as const,
    })),
    ...repositories.filter((item) => item.status === "indexing").slice(0, 3).map((item) => ({
      id: `indexing-${item.id}`,
      title: "Repository indexing",
      detail: `${item.fullName} is being indexed. Progress is not recorded yet.`,
      time: item.lastActivity,
      kind: "indexing" as const,
    })),
  ];
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: workspace.role,
  }));
  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  const initialQuestion =
    params.repo && params.file
      ? `Explain ${params.file}${params.line ? `:${params.line}` : ""} in ${params.repo}.`
      : undefined;

  return (
    <DashboardOverview
      user={{
        name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
        email: session.user.email,
      }}
      workspaces={workspaceLinks}
      workspaceId={selectedWorkspace?.id}
      workspaceName={selectedWorkspace?.slug ?? "Workspace"}
      githubStatus={githubStatus}
      githubFeedback={buildGitHubFeedback(params)}
      fontClassName={fontClassName}
      initialQuestion={initialQuestion}
      repositories={repositories}
      investigations={investigations}
      notifications={notifications}
      aiConfigured={isAiProviderConfigured()}
      aiEnabled={selectedWorkspace?.aiInvestigationsEnabled ?? true}
    />
  );
}

export default function DashboardPage({ searchParams }: DashboardPageProps) {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center bg-[#f7f7fb] text-sm text-[#6b6a80]">Loading your dashboard…</div>}>
      <AuthenticatedDashboardContent searchParams={searchParams} />
    </Suspense>
  );
}
