CREATE TABLE "WorkspaceGitHubDisconnect" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleteAfter" TIMESTAMP(3) NOT NULL,
    "canceledAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "WorkspaceGitHubDisconnect_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WorkspaceGitHubDisconnect_workspaceId_requestedAt_idx"
ON "WorkspaceGitHubDisconnect"("workspaceId", "requestedAt");

CREATE INDEX "WorkspaceGitHubDisconnect_deleteAfter_canceledAt_completedAt_idx"
ON "WorkspaceGitHubDisconnect"("deleteAfter", "canceledAt", "completedAt");

CREATE UNIQUE INDEX "WorkspaceGitHubDisconnect_one_active_per_workspace_idx"
ON "WorkspaceGitHubDisconnect"("workspaceId")
WHERE "canceledAt" IS NULL AND "completedAt" IS NULL;

ALTER TABLE "WorkspaceGitHubDisconnect"
ADD CONSTRAINT "WorkspaceGitHubDisconnect_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
