import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { requireAuthenticatedUserId } from "@/lib/auth-session";
import { isServiceError } from "@/lib/services/errors";
import {
  getWorkspaceForUser,
  listWorkspaceMembers,
} from "@/lib/services/workspace-service";
import { listRepositoriesForWorkspace } from "@/lib/services/repository-service";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { WorkspaceDetailClient } from "@/components/workspaces/workspace-detail-client";
import { WorkspaceRepositoriesSection } from "@/components/repositories/workspace-repositories-section";

export const metadata: Metadata = {
  title: "Workspace Details | RepoTapestry",
  description: "Manage workspace settings, members, and ownership.",
};

interface WorkspaceDetailPageProps {
  params: Promise<{ workspaceId: string }>;
}

async function WorkspaceDetailContent({
  params,
}: WorkspaceDetailPageProps) {
  const userId = await requireAuthenticatedUserId("/sign-in");
  const { workspaceId } = await params;

  let workspace;
  let members;
  let repositories;
  let loadError: string | null = null;

  try {
    [workspace, members, repositories] = await Promise.all([
      getWorkspaceForUser(userId, workspaceId),
      listWorkspaceMembers(userId, workspaceId),
      listRepositoriesForWorkspace(userId, workspaceId),
    ]);
  } catch (error) {
    loadError = isServiceError(error)
      ? error.message
      : "Unable to load this workspace.";
  }

  if (loadError || !workspace || !members || !repositories) {
    return (
      <div className="rounded-2xl border border-zinc-200 bg-white p-8 text-center dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
          Workspace unavailable
        </h2>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          {loadError ?? "Unable to load this workspace."}
        </p>
        <Link
          href="/workspaces"
          className="mt-5 inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Back to workspaces
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <WorkspaceRepositoriesSection
        workspaceId={workspace.id}
        userRole={workspace.role}
        initialRepositories={repositories.map((repo) => ({
          id: repo.id,
          workspaceId: repo.workspaceId,
          provider: repo.provider,
          owner: repo.owner,
          name: repo.name,
          fullName: repo.fullName,
          defaultBranch: repo.defaultBranch,
          visibility: repo.visibility,
          indexingStatus: repo.indexingStatus,
          revisionCount: repo.revisionCount,
          graphNodeCount: repo.graphNodeCount,
          investigationCount: repo.investigationCount,
          createdAt: repo.createdAt.toISOString(),
        }))}
      />

      <WorkspaceDetailClient
        currentUserId={userId}
        initialWorkspace={{
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          role: workspace.role,
          memberCount: workspace.memberCount,
          repositoryCount: workspace.repositoryCount,
          createdAt: workspace.createdAt.toISOString(),
          updatedAt: workspace.updatedAt.toISOString(),
        }}
        initialMembers={members.map((m) => ({
          id: m.id,
          workspaceId: m.workspaceId,
          userId: m.userId,
          role: m.role,
          createdAt: m.createdAt.toISOString(),
          user: m.user,
        }))}
      />
    </div>
  );
}

export default function WorkspaceDetailPage({
  params,
}: WorkspaceDetailPageProps) {
  return (
    <div className="min-h-screen bg-zinc-50 px-6 py-10 dark:bg-zinc-950">
      <div className="mx-auto max-w-4xl space-y-8">
        <header className="flex flex-col gap-4 border-b border-zinc-200 pb-6 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-3 text-sm text-zinc-500 dark:text-zinc-400">
              <Link
                href="/dashboard"
                className="hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Dashboard
              </Link>
              <span>/</span>
              <Link
                href="/workspaces"
                className="hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Workspaces
              </Link>
              <span>/</span>
              <span className="text-zinc-900 dark:text-zinc-100">Details</span>
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              Workspace Details
            </h1>
          </div>
          <SignOutButton />
        </header>

        <Suspense
          fallback={
            <div className="rounded-2xl border border-zinc-200 bg-white p-8 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
              Loading workspace details...
            </div>
          }
        >
          <WorkspaceDetailContent params={params} />
        </Suspense>
      </div>
    </div>
  );
}
