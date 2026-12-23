import type { Metadata } from "next";
import { cookies } from "next/headers";
import { requireAuthenticatedUserId } from "@/lib/auth-session";
import { getServerEnv } from "@/lib/env";
import { getWorkspaceDirectoryForUser } from "@/lib/services/workspace-directory-service";
import { WorkspaceDirectoryClient } from "@/components/workspaces/workspace-directory-client";
import { workspaceFontClassName } from "./workspace-fonts";

export const metadata: Metadata = {
  title: "Workspaces | RepoTapestry",
  description: "Switch between workspaces, create one, or accept an invitation.",
};

// This route reads the signed-in session and PostgreSQL on every request.
export const instant = false;

export default async function WorkspacesPage() {
  const userId = await requireAuthenticatedUserId(`/sign-in?next=${encodeURIComponent("/workspaces")}`);
  const cookieStore = await cookies();
  const activeWorkspaceId = cookieStore.get("rt-active-workspace")?.value;
  const data = await getWorkspaceDirectoryForUser(userId, undefined, { activeWorkspaceId });
  const publicHost = new URL(getServerEnv().appUrl).host;
  return (
    <div className={workspaceFontClassName}>
      <WorkspaceDirectoryClient data={data} publicHost={publicHost} activeWorkspaceId={activeWorkspaceId ?? null} />
    </div>
  );
}
