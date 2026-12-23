import { notFound } from "next/navigation";
import type { WorkspaceDirectoryData } from "@/lib/services/workspace-directory-service";
import { WorkspaceDirectoryClient } from "@/components/workspaces/workspace-directory-client";
import { workspaceFontClassName } from "../../workspace-fonts";

export default function WorkspaceReturningPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  const fixture: WorkspaceDirectoryData = {
    renderedAt: "2026-12-21T08:00:00.000Z",
    mode: "returning",
    viewer: { name: "Maya Lin" },
    workspaces: [
      { id: "preview-acme", name: "Acme Engineering", slug: "acme-eng", role: "OWNER", memberCount: 7, repositoryCount: 12, lastActiveAt: "2026-12-21T05:30:00.000Z" },
      { id: "preview-northwind", name: "Northwind Platform", slug: "northwind", role: "ADMIN", memberCount: 11, repositoryCount: 4, lastActiveAt: "2026-12-18T07:30:00.000Z" },
      { id: "preview-sandbox", name: "Personal sandbox", slug: "maya-sandbox", role: "OWNER", memberCount: 1, repositoryCount: 1, lastActiveAt: "2026-12-07T07:30:00.000Z" },
    ],
    invitations: [
      { id: "preview-invitation-northwind", workspaceName: "Northwind Platform", workspaceInitial: "N", inviterName: "Priya Nair", role: "ADMIN", expiresAt: "2026-12-26T08:00:00.000Z" },
      { id: "preview-invitation-helix", workspaceName: "Helix Labs", workspaceInitial: "H", inviterName: "Samira Haddad", role: "MEMBER", expiresAt: "2026-12-23T08:00:00.000Z" },
    ],
    lastUsedWorkspaceId: "preview-acme",
  };
  return <div className={workspaceFontClassName}><WorkspaceDirectoryClient data={fixture} publicHost="repotapestry.dev" activeWorkspaceId={null} previewOnly /></div>;
}
