import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { EvolutionStitchView } from "@/components/evolution/evolution-stitch-view";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { isAiProviderConfigured } from "@/lib/ai/provider";
import type { EvolutionPageData } from "@/lib/evolution/types";
import { requireAuth } from "@/lib/auth-session";
import { isServiceError } from "@/lib/services/errors";
import { getRepositoryEvolutionCommit, listRepositoryEvolution } from "@/lib/services/repository-evolution-history-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Repository Evolution | RepoTapestry",
  description: "Trace repository commits, source changes, dependency updates, and affected investigations.",
};

interface EvolutionPageProps {
  searchParams: Promise<{ workspace?: string; repo?: string; commit?: string; range?: string; module?: string; branch?: string; compare?: string }>;
}

function EvolutionSkeleton() {
  return <div className="flex h-dvh overflow-hidden bg-[#F7F7FA]"><div className="hidden w-16 shrink-0 border-r border-[#E5E3EE] bg-[#F0EFF6] lg:block" /><div className="flex min-w-0 flex-1 flex-col"><div className="h-[52px] shrink-0 border-b border-[#E5E3EE] bg-white" /><div className="flex-1 p-4 lg:p-6"><div className="grid h-full gap-4 lg:grid-cols-2"><div className="animate-pulse rounded-xl border border-[#E5E3EE] bg-white" /><div className="animate-pulse rounded-xl border border-[#E5E3EE] bg-white" /></div></div></div></div>;
}

function emptyPageData(input: {
  workspaceId: string;
  workspaceSlug: string;
  repository: { id: string; fullName: string; owner: string; name: string; defaultBranch: string } | null;
  branch?: string;
  syncState?: EvolutionPageData["syncState"];
}): EvolutionPageData {
  const repository = input.repository;
  return {
    repository: {
      id: repository?.id ?? "",
      workspaceId: input.workspaceId,
      fullName: repository?.fullName ?? "No repository selected",
      workspaceSlug: input.workspaceSlug,
      branch: input.branch?.trim() || repository?.defaultBranch || "main",
      headSha: "",
      indexedSha: null,
      url: repository ? `https://github.com/${repository.owner}/${repository.name}` : "https://github.com",
    },
    stats: { commits: 0, filesChanged: 0, modulesAffected: 0, dependencyChanges: 0 },
    commits: [],
    selectedSha: null,
    totalCommits: 0,
    hasNextPage: false,
    moduleOptions: [],
    availableTags: [],
    syncState: input.syncState ?? "NOT_SYNCED",
    referenceTime: new Date().toISOString(),
    nextCursor: null,
  };
}

async function AuthenticatedEvolutionContent({ searchParams }: EvolutionPageProps) {
  const [session, params] = await Promise.all([requireAuth("/sign-in"), searchParams]);
  const workspaces = await listWorkspacesForUser(session.user.id);
  const workspaceLinks: DashboardWorkspaceLink[] = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: workspace.role,
  }));
  const requestedWorkspaceId = params.workspace?.trim() || null;
  const workspace = requestedWorkspaceId
    ? workspaces.find((item) => item.id === requestedWorkspaceId) ?? null
    : workspaces[0] ?? null;
  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  let repositories: Awaited<ReturnType<typeof listRepositoriesForWorkspace>> = [];
  let selectedRepository: (typeof repositories)[number] | null = null;
  let data: EvolutionPageData = emptyPageData({
    workspaceId: workspace?.id ?? "",
    workspaceSlug: workspace?.slug ?? "Workspace",
    repository: null,
  });
  let loadError: string | null = null;

  if (requestedWorkspaceId && !workspace) {
    loadError = "That workspace is not available on this account.";
  } else if (workspace) {
    repositories = await listRepositoriesForWorkspace(session.user.id, workspace.id);
    const requestedRepo = params.repo?.trim();
    selectedRepository = requestedRepo
      ? repositories.find((repo) => repo.id === requestedRepo || repo.fullName.toLowerCase() === requestedRepo.toLowerCase()) ?? null
      : repositories[0] ?? null;

    if (requestedRepo && !selectedRepository) {
      loadError = "That repository is not available in this workspace or your GitHub read access has changed.";
      data = emptyPageData({ workspaceId: workspace.id, workspaceSlug: workspace.slug, repository: null, syncState: "ACCESS_REVOKED" });
    } else if (selectedRepository) {
      data = emptyPageData({ workspaceId: workspace.id, workspaceSlug: workspace.slug, repository: selectedRepository, branch: params.branch });
      const range = params.range === "30d" || params.range?.startsWith("since:") ? params.range : "14d";
      try {
        data = await listRepositoryEvolution(session.user.id, workspace.id, selectedRepository.id, {
          range,
          module: params.module,
          branch: params.branch,
          commit: params.commit,
          limit: 20,
        });
        if (data.selectedSha) {
          try {
            const selected = await getRepositoryEvolutionCommit(session.user.id, workspace.id, selectedRepository.id, data.selectedSha);
            data = { ...data, commits: data.commits.map((commit) => commit.sha === selected.sha ? selected : commit) };
          } catch (error) {
            loadError = isServiceError(error) ? error.message : "Unable to load the selected commit details.";
          }
        }
      } catch (error) {
        loadError = isServiceError(error) ? error.message : "Unable to load repository evolution.";
      }
    }
  }

  return <EvolutionStitchView
    key={`${workspace?.id ?? "none"}:${selectedRepository?.id ?? "none"}:${params.branch ?? ""}:${params.range ?? "14d"}:${params.module ?? "all"}:${params.commit ?? ""}:${params.compare ?? ""}`}
    data={data}
    user={{ name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer", email: session.user.email }}
    workspaces={workspaceLinks}
    workspace={workspace ? { id: workspace.id, name: workspace.name, slug: workspace.slug, role: workspace.role } : null}
    repositories={repositories.map((repo) => ({ id: repo.id, fullName: repo.fullName }))}
    selectedRepositoryId={selectedRepository?.id ?? null}
    aiAvailable={isAiProviderConfigured()}
    aiEnabled={workspace?.aiInvestigationsEnabled ?? true}
    repositoryExcluded={selectedRepository?.aiExcluded ?? false}
    initialRange={params.range}
    initialModule={params.module}
    initialCommit={params.commit}
    initialCompareOpen={params.compare === "1"}
    interactive
    loadError={loadError}
    fontClassName={fontClassName}
  />;
}

export default function EvolutionPage({ searchParams }: EvolutionPageProps) {
  return <Suspense fallback={<EvolutionSkeleton />}><AuthenticatedEvolutionContent searchParams={searchParams} /></Suspense>;
}
