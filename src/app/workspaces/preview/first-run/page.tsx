import { notFound } from "next/navigation";
import type { WorkspaceDirectoryData } from "@/lib/services/workspace-directory-service";
import { WorkspaceDirectoryClient } from "@/components/workspaces/workspace-directory-client";
import { workspaceFontClassName } from "../../workspace-fonts";

export default function WorkspaceFirstRunPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  const fixture: WorkspaceDirectoryData = {
    renderedAt: "2026-12-21T08:00:00.000Z",
    mode: "first-run",
    viewer: { name: "Maya Lin" },
    workspaces: [],
    invitations: [],
    lastUsedWorkspaceId: null,
  };
  return <div className={workspaceFontClassName}><WorkspaceDirectoryClient data={fixture} publicHost="repotapestry.dev" activeWorkspaceId={null} previewOnly /></div>;
}
