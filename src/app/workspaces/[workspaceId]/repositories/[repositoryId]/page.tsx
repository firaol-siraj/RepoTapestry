import { Suspense } from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import Link from "next/link";
import type { DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import {
  RepositoryDetailClient,
  type WorkspaceSidebarRepository,
} from "@/components/repositories/repository-detail-client";
import { requireAuth } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { isServiceError } from "@/lib/services/errors";
import { getGitHubConnectionStatus } from "@/lib/services/github-integration-service";
import { getRepositoryForWorkspace } from "@/lib/services/repository-service";
import {
  getWorkspaceForUser,
  listWorkspacesForUser,
} from "@/lib/services/workspace-service";

const overpass = localFont({
  src: "../../../../fonts/Overpass-latin.woff2",
  weight: "400 700",
  variable: "--font-overpass",
  display: "swap",
});
const commissioner = localFont({
  src: "../../../../fonts/Commissioner-latin.woff2",
  weight: "400 700",
  variable: "--font-commissioner",
  display: "swap",
});
const redHatMono = localFont({
  src: "../../../../fonts/RedHatMono-latin.woff2",
  weight: "400 700",
  variable: "--font-red-hat-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Repository Details | RepoTapestry",
  description: "View repository metadata, indexing status, and codebase intelligence.",
};

interface RepositoryDetailPageProps {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

function RepositoryDetailSkeleton() {
  return (
    <div className="min-h-screen bg-[#f7f7fa] text-[#5d5c70]">
      <div className="hidden h-screen w-[300px] border-r border-[#e1e0eb] bg-[#f0eff6] lg:block" />
      <div className="lg:pl-[300px]">
        <div className="h-[52px] border-b border-[#e4e3ed] bg-white" />
        <div className="mx-auto max-w-[1040px] px-4 py-6 sm:px-6 lg:px-8">
          <div className="h-12 w-72 animate-pulse rounded-lg bg-[#ecebf3]" />
          <div className="mt-4 h-24 animate-pulse rounded-xl border border-[#e5e3ee] bg-white" />
          <div className="mt-4 h-20 animate-pulse rounded-xl border border-[#e5e3ee] bg-white" />
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="h-36 animate-pulse rounded-xl border border-[#e5e3ee] bg-white" />
            <div className="h-36 animate-pulse rounded-xl border border-[#e5e3ee] bg-white" />
          </div>
        </div>
      </div>
    </div>
  );
}

async function RepositoryDetailContent({
  params,
}: RepositoryDetailPageProps) {
  const [session, { workspaceId, repositoryId }] = await Promise.all([
    requireAuth("/sign-in"),
    params,
  ]);

  let workspace;
  let repository;
  let workspaces: DashboardWorkspaceLink[] = [];
  let workspaceRepositories: WorkspaceSidebarRepository[] = [];
  let githubConnected = false;
  let loadError: string | null = null;

  try {
    const [
      userWorkspaces,
      loadedWorkspace,
      loadedRepository,
      sidebarRepos,
      ghStatus,
    ] = await Promise.all([
      listWorkspacesForUser(session.user.id),
      getWorkspaceForUser(session.user.id, workspaceId),
      getRepositoryForWorkspace(session.user.id, workspaceId, repositoryId),
      prisma.repository.findMany({
        where: { workspaceId },
        select: {
          id: true,
          owner: true,
          name: true,
          fullName: true,
          defaultBranch: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      getGitHubConnectionStatus(session.user.id),
    ]);

    workspaces = userWorkspaces.map((item) => ({
      id: item.id,
      name: item.name,
      slug: item.slug,
      role: item.role,
    }));
    workspace = loadedWorkspace;
    repository = loadedRepository;
    workspaceRepositories = sidebarRepos;
    githubConnected = ghStatus.connected;
  } catch (error) {
    loadError = isServiceError(error)
      ? error.message
      : "Unable to load this repository.";
  }

  const fontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;

  if (loadError || !workspace || !repository) {
    return (
      <div className={`min-h-screen bg-[#f7f7fa] px-4 py-12 text-[#14131f] ${fontClassName}`}>
        <div className="mx-auto max-w-lg rounded-xl border border-[#e5e3ee] bg-white p-8 text-center">
          <h1 className="font-headline text-[18px] font-semibold text-[#14131f]">
            Repository unavailable
          </h1>
          <p className="mt-2 text-sm text-[#5d5c70]">
            {loadError ?? "Unable to load this repository."}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Link
              href={`/dashboard/repositories?workspace=${encodeURIComponent(workspaceId)}`}
              className="inline-flex rounded-md bg-[#2a2fc9] px-4 py-2 text-sm font-medium text-white hover:bg-[#2226ca]"
            >
              Back to repositories
            </Link>
            <Link
              href="/workspaces"
              className="inline-flex rounded-md border border-[#e5e3ee] bg-white px-4 py-2 text-sm font-medium text-[#14131f] hover:bg-[#f5f2ff]"
            >
              Workspaces
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <RepositoryDetailClient
      user={{
        name:
          session.user.name?.trim() ||
          session.user.email.split("@")[0] ||
          "Developer",
        email: session.user.email,
      }}
      workspaces={workspaces}
      workspaceName={workspace.name}
      workspaceRepositories={workspaceRepositories}
      githubConnected={githubConnected}
      fontClassName={fontClassName}
      userRole={workspace.role}
      initialRepository={{
        id: repository.id,
        workspaceId: repository.workspaceId,
        provider: repository.provider,
        externalId: repository.externalId,
        owner: repository.owner,
        name: repository.name,
        fullName: repository.fullName,
        defaultBranch: repository.defaultBranch,
        visibility: repository.visibility,
        indexingStatus: repository.indexingStatus,
        indexingError: repository.indexingError,
        indexTruncated: repository.indexTruncated,
        indexTruncationReason: repository.indexTruncationReason ?? null,
        currentRevisionId: repository.currentRevisionId,
        lastIndexedAt: repository.lastIndexedAt?.toISOString() ?? null,
        currentRevision: repository.currentRevision
          ? {
              id: repository.currentRevision.id,
              commitSha: repository.currentRevision.commitSha,
              branch: repository.currentRevision.branch,
              indexingStatus: repository.currentRevision.indexingStatus,
              indexedAt:
                repository.currentRevision.indexedAt?.toISOString() ?? null,
            }
          : null,
        revisionCount: repository.revisionCount,
        graphNodeCount: repository.graphNodeCount,
        graphEdgeCount: repository.graphEdgeCount,
        investigationCount: repository.investigationCount,
        latestJob: repository.latestJob ?? null,
        createdAt: repository.createdAt.toISOString(),
        updatedAt: repository.updatedAt.toISOString(),
      }}
    />
  );
}

export default function RepositoryDetailPage({
  params,
}: RepositoryDetailPageProps) {
  return (
    <Suspense fallback={<RepositoryDetailSkeleton />}>
      <RepositoryDetailContent params={params} />
    </Suspense>
  );
}
