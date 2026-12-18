import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import localFont from "next/font/local";
import { ArchitectureDashboard } from "@/components/architecture/architecture-dashboard";
import { ArchitectureCompareView } from "@/components/architecture/architecture-compare-view";
import type { DashboardSearchRepository } from "@/components/dashboard/dashboard-header";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import type {
  ArchitectureDepth,
  ArchitectureGraphResponse,
  ArchitectureRevisionOption,
} from "@/lib/architecture/types";
import { requireAuth } from "@/lib/auth-session";
import {
  getArchitectureCompareForUser,
  getArchitectureGraphForUser,
  listArchitectureRevisionsForUser,
} from "@/lib/services/architecture-service";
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
  title: "Architecture | RepoTapestry",
  description: "Explore repository module architecture, dependencies, and source evidence.",
};

interface ArchitecturePageProps {
  searchParams: Promise<{
    workspace?: string;
    repo?: string;
    ref?: string;
    depth?: string;
    layers?: string | string[];
    selected?: string;
    edge?: string;
    only?: string;
    q?: string;
    base?: string;
    head?: string;
  }>;
}

function ArchitectureSkeleton() {
  return (
    <div className="min-h-screen bg-[#F7F7FA] text-[#5D5C70]">
      <div className="hidden h-screen w-[76px] border-r border-[#E5E3EE] bg-[#F0EFF6] lg:block" />
      <div className="lg:pl-[76px]">
        <div className="h-[52px] border-b border-[#E5E3EE] bg-white" />
        <div className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6 lg:px-8">
          <div className="h-9 animate-pulse rounded-[12px] border border-[#E5E3EE] bg-white" />
          <div className="mt-3 grid gap-4 lg:grid-cols-[70fr_30fr]">
            <div className="h-[560px] animate-pulse rounded-[12px] border border-[#E5E3EE] bg-white" />
            <div className="h-[560px] animate-pulse rounded-[12px] border border-[#E5E3EE] bg-white" />
          </div>
        </div>
      </div>
    </div>
  );
}

async function AuthenticatedArchitectureContent({ searchParams }: ArchitecturePageProps) {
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

  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  const repos = selectedWorkspace
    ? await listRepositoriesForWorkspace(session.user.id, selectedWorkspace.id)
    : [];

  const repoParam = params.repo?.trim();
  const targetRepo = repoParam
    ? repos.find(
        (r) =>
          r.id === repoParam ||
          r.fullName.toLowerCase() === repoParam.toLowerCase(),
      ) ?? null
    : null;

  if (!targetRepo) {
    return (
      <div className={`dashboard-page min-h-screen bg-[#F7F7FA] px-4 py-12 text-[#14131F] ${fontClassName}`}>
        <div className="mx-auto max-w-2xl">
          <div className="dash-card p-6">
            <p className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[#5D5C70]">
              {selectedWorkspace?.slug ?? "Workspace"} / Architecture
            </p>
            <h1 className="mt-2 font-headline text-2xl font-semibold tracking-[-0.02em] text-[#14131F]">
              Choose a repository
            </h1>
            <p className="mt-1 text-sm text-[#5D5C70]">
              Select a repository you have GitHub read access to explore its Strata module graph.
            </p>
            {repos.length ? (
              <ul className="mt-5 divide-y divide-[#E5E3EE] rounded-[12px] border border-[#E5E3EE]">
                {repos.map((repo) => (
                  <li key={repo.id}>
                    <Link
                      href={`/dashboard/architecture?workspace=${encodeURIComponent(repo.workspaceId)}&repo=${encodeURIComponent(repo.fullName)}`}
                      className="flex items-center justify-between px-4 py-3 text-sm transition-colors hover:bg-[#FAF9FD]"
                    >
                      <span className="font-rt-mono font-medium text-[#14131F]">
                        {repo.fullName}
                      </span>
                      <span className="text-xs text-[#5D5C70]">
                        {repo.defaultBranch} · {repo.indexingStatus.toLowerCase()}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-5 rounded-[12px] border border-dashed border-[#E5E3EE] p-6 text-center text-sm text-[#5D5C70]">
                No readable repositories found in this workspace.
                <div className="mt-3">
                  <Link
                    href="/dashboard/repositories"
                    className="inline-flex rounded-[12px] bg-[#2A2FC9] px-4 py-2 text-xs font-medium text-white hover:bg-[#2226CA]"
                  >
                    Go to Repositories
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const depth: ArchitectureDepth = params.depth === "symbols" ? "symbols" : "modules";
  let initialGraph: ArchitectureGraphResponse | undefined;
  let initialRevisions: ArchitectureRevisionOption[] = [];
  let loadError: string | null = null;

  try {
    [initialGraph, initialRevisions] = await Promise.all([
      getArchitectureGraphForUser(session.user.id, targetRepo.id, {
        ref: params.ref ?? undefined,
        depth,
        focus: params.selected ?? undefined,
      }),
      listArchitectureRevisionsForUser(session.user.id, targetRepo.id),
    ]);
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Unable to load architecture graph.";
  }

  const searchRepositories: DashboardSearchRepository[] = repos.map((r) => ({
    id: r.id,
    owner: r.owner,
    name: r.name,
    fullName: r.fullName,
    branch: r.defaultBranch,
    commit: null,
    files: null,
  }));

  if (params.base && params.head) {
    const comparison = await getArchitectureCompareForUser(
      session.user.id,
      targetRepo.id,
      params.base,
      params.head,
    );
    return (
      <ArchitectureCompareView
        user={{
          name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
          email: session.user.email,
        }}
        workspaces={workspaceLinks}
        workspace={{
          id: selectedWorkspace!.id,
          name: selectedWorkspace!.name,
          slug: selectedWorkspace!.slug,
          role: selectedWorkspace!.role,
        }}
        repositories={searchRepositories}
        selectedRepositoryId={targetRepo.id}
        comparison={comparison}
        fontClassName={fontClassName}
      />
    );
  }

  return (
    <ArchitectureDashboard
      key={targetRepo.id}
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
      initialGraph={initialGraph}
      initialRevisions={initialRevisions}
      initialSelectedNodeId={params.selected ?? undefined}
      initialSelectedEdgeId={params.edge ?? undefined}
      initialOnly={params.only === "1" || params.only === "true"}
      initialModuleQuery={params.q ?? ""}
      loadError={loadError}
      aiEnabled={selectedWorkspace?.aiInvestigationsEnabled ?? true}
      repositoryExcluded={targetRepo.aiExcluded}
    />
  );
}

export default function ArchitecturePage({ searchParams }: ArchitecturePageProps) {
  return (
    <Suspense fallback={<ArchitectureSkeleton />}>
      <AuthenticatedArchitectureContent searchParams={searchParams} />
    </Suspense>
  );
}
