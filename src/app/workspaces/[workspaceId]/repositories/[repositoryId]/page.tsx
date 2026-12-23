import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { requireAuthenticatedUserId } from "@/lib/auth-session";
import { isServiceError } from "@/lib/services/errors";
import { getRepositoryForWorkspace } from "@/lib/services/repository-service";
import { getWorkspaceForUser } from "@/lib/services/workspace-service";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { RepositoryDetailClient } from "@/components/repositories/repository-detail-client";

export const metadata: Metadata = {
  title: "Repository Details | RepoTapestry",
  description: "View and manage repository metadata.",
};

interface RepositoryDetailPageProps {
  params: Promise<{ workspaceId: string; repositoryId: string }>;
}

async function RepositoryDetailContent({
  params,
}: RepositoryDetailPageProps) {
  const userId = await requireAuthenticatedUserId("/sign-in");
  const { workspaceId, repositoryId } = await params;

  let workspace;
  let repository;
  let loadError: string | null = null;

  try {
    [workspace, repository] = await Promise.all([
      getWorkspaceForUser(userId, workspaceId),
      getRepositoryForWorkspace(userId, workspaceId, repositoryId),
    ]);
  } catch (error) {
    loadError = isServiceError(error)
      ? error.message
      : "Unable to load this repository.";
  }

  if (loadError || !workspace || !repository) {
    return (
      <div className="rounded-2xl border border-[#26354A] bg-[#0B1628] p-8 text-center">
        <h2 className="text-lg font-semibold text-[#E2EAF8]">
          Repository unavailable
        </h2>
        <p className="mt-2 text-sm text-[#A7B6CA]">
          {loadError ?? "Unable to load this repository."}
        </p>
        <Link
          href={`/workspaces/${workspaceId}`}
          className="mt-5 inline-flex rounded-lg bg-[#38BDF8] px-4 py-2 text-sm font-medium text-[#062033] hover:brightness-110"
        >
          Back to workspace
        </Link>
      </div>
    );
  }

  return (
    <RepositoryDetailClient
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
        currentRevisionId: repository.currentRevisionId,
        lastIndexedAt: repository.lastIndexedAt?.toISOString() ?? null,
        currentRevision: repository.currentRevision
          ? {
              id: repository.currentRevision.id,
              commitSha: repository.currentRevision.commitSha,
              branch: repository.currentRevision.branch,
              indexingStatus: repository.currentRevision.indexingStatus,
              indexedAt: repository.currentRevision.indexedAt?.toISOString() ?? null,
            }
          : null,
        revisionCount: repository.revisionCount,
        graphNodeCount: repository.graphNodeCount,
        graphEdgeCount: repository.graphEdgeCount,
        investigationCount: repository.investigationCount,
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
    <div className="min-h-screen bg-[#070F1E] px-5 py-8 text-[#E2EAF8] sm:px-8 sm:py-10">
      <div className="mx-auto max-w-6xl space-y-7">
        <header className="flex flex-col gap-4 border-b border-[#26354A] pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-3 text-sm text-[#8191A8]">
              <Link
                href="/dashboard"
                className="transition-colors hover:text-[#7DD3FC]"
              >
                Dashboard
              </Link>
              <span>/</span>
              <Link
                href="/workspaces"
                className="transition-colors hover:text-[#7DD3FC]"
              >
                Workspaces
              </Link>
              <span>/</span>
              <span className="text-[#D7E2F3]">
                Repository
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#E2EAF8]">
              Repository workspace
            </h1>
          </div>
          <SignOutButton />
        </header>

        <Suspense
          fallback={
            <div className="rounded-2xl border border-[#26354A] bg-[#0B1628] p-8 text-sm text-[#A7B6CA]">
              Loading repository details...
            </div>
          }
        >
          <RepositoryDetailContent params={params} />
        </Suspense>
      </div>
    </div>
  );
}
