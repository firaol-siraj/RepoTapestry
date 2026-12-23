CREATE TYPE "WorkspaceInvitationStatus" AS ENUM ('PENDING', 'EXPIRED', 'REVOKED', 'ACCEPTED');

ALTER TABLE "WorkspaceMember"
ADD COLUMN "lastActiveAt" TIMESTAMP(3);

ALTER TABLE "Investigation"
ADD COLUMN "creatorMembershipRemovedAt" TIMESTAMP(3);

CREATE TABLE "WorkspaceInvitation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "emailNormalized" TEXT NOT NULL,
    "role" "WorkspaceRole" NOT NULL DEFAULT 'MEMBER',
    "tokenHash" TEXT NOT NULL,
    "status" "WorkspaceInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "invitedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "emailDeliveredAt" TIMESTAMP(3),
    CONSTRAINT "WorkspaceInvitation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WorkspaceInvitationAction" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "emailHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkspaceInvitationAction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkspaceInvitation_tokenHash_key" ON "WorkspaceInvitation"("tokenHash");
CREATE INDEX "WorkspaceInvitation_workspaceId_status_createdAt_idx" ON "WorkspaceInvitation"("workspaceId", "status", "createdAt");
CREATE INDEX "WorkspaceInvitation_emailNormalized_createdAt_idx" ON "WorkspaceInvitation"("emailNormalized", "createdAt");
CREATE INDEX "WorkspaceInvitation_expiresAt_status_idx" ON "WorkspaceInvitation"("expiresAt", "status");
CREATE INDEX "WorkspaceInvitationAction_workspaceId_createdAt_idx" ON "WorkspaceInvitationAction"("workspaceId", "createdAt");
CREATE INDEX "WorkspaceInvitationAction_emailHash_createdAt_idx" ON "WorkspaceInvitationAction"("emailHash", "createdAt");

ALTER TABLE "WorkspaceInvitation"
ADD CONSTRAINT "WorkspaceInvitation_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkspaceInvitation"
ADD CONSTRAINT "WorkspaceInvitation_invitedById_fkey"
FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WorkspaceInvitationAction"
ADD CONSTRAINT "WorkspaceInvitationAction_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkspaceInvitationAction"
ADD CONSTRAINT "WorkspaceInvitationAction_invitationId_fkey"
FOREIGN KEY ("invitationId") REFERENCES "WorkspaceInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
