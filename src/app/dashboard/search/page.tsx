import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { CodeSearchDashboard } from "@/components/search/code-search-dashboard";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { requireAuth } from "@/lib/auth-session";
import { getSearchFacetsForUser } from "@/lib/services/code-search-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
import type { SearchFacetsResponse, SearchScope } from "@/lib/search/types";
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
  title: "Code Search | RepoTapestry",
  description: "Search indexed repositories, symbols, and source code.",
};

interface CodeSearchPageProps {
  searchParams: Promise<{
    workspace?: string;
    q?: string;
    scope?: string;
    repo?: string | string[];
    lang?: string | string[];
    path?: string;
    branch?: string | string[];
    case?: string;
    regex?: string;
    file?: string;
    line?: string;
  }>;
}

function toArray(val: string | string[] | undefined): string[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function normalizeScope(val: string | undefined): SearchScope {
  if (val === "code" || val === "symbols" || val === "files") return val;
  return "all";
}

function CodeSearchSkeleton() {
  return (
    <div className="min-h-screen bg-[#F7F7FA] text-[#5D5C70]">
      <div className="hidden h-screen w-[76px] border-r border-[#E5E3EE] bg-[#F0EFF6] lg:block" />
      <div className="lg:pl-[76px]">
        <div className="h-[52px] border-b border-[#E5E3EE] bg-white" />
        <div className="mx-auto max-w-[1280px] px-4 py-4 sm:px-6 lg:px-8">
          <div className="h-10 animate-pulse rounded-[12px] border border-[#E5E3EE] bg-white" />
          <div className="mt-4 grid gap-4 lg:grid-cols-[45fr_55fr]">
            <div className="h-[540px] animate-pulse rounded-[12px] border border-[#E5E3EE] bg-white" />
            <div className="h-[540px] animate-pulse rounded-[12px] border border-[#E5E3EE] bg-white" />
          </div>
        </div>
      </div>
    </div>
  );
}

async function AuthenticatedCodeSearchContent({ searchParams }: CodeSearchPageProps) {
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
  const repositories = selectedWorkspace ? await listRepositoriesForWorkspace(session.user.id, selectedWorkspace.id) : [];

  let initialFacets: SearchFacetsResponse = {
    repositories: [],
    languages: [],
    branches: [],
  };
  try {
    initialFacets = await getSearchFacetsForUser(session.user.id, selectedWorkspace?.id);
  } catch {
    // Handled gracefully in client UI
  }

  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  return (
    <CodeSearchDashboard
      key={selectedWorkspace?.id ?? "none"}
      user={{
        name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
        email: session.user.email,
      }}
      workspaces={workspaceLinks}
      workspaceName={selectedWorkspace?.slug ?? "acme-eng"}
      workspaceId={selectedWorkspace?.id}
      fontClassName={fontClassName}
      initialQuery={params.q ?? ""}
      initialScope={normalizeScope(params.scope)}
      initialRepos={toArray(params.repo)}
      initialLangs={toArray(params.lang)}
      initialPath={params.path ?? ""}
      initialBranches={toArray(params.branch)}
      initialCaseSensitive={params.case === "1" || params.case === "true"}
      initialRegex={params.regex === "1" || params.regex === "true"}
      initialFile={params.file ?? ""}
      initialLine={params.line ? Number.parseInt(params.line, 10) || 1 : 1}
      initialFacets={initialFacets}
      useFixture={false}
      aiEnabled={selectedWorkspace?.aiInvestigationsEnabled ?? true}
      aiExcludedRepositories={repositories.filter((repository) => repository.aiExcluded).map((repository) => repository.fullName)}
    />
  );
}

export default function CodeSearchPage({ searchParams }: CodeSearchPageProps) {
  return (
    <Suspense fallback={<CodeSearchSkeleton />}>
      <AuthenticatedCodeSearchContent searchParams={searchParams} />
    </Suspense>
  );
}
