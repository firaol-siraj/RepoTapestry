CREATE TYPE "RepositoryIndexJobKind" AS ENUM ('MANUAL', 'WORKSPACE_REINDEX', 'AUTO_UPDATE');
CREATE TYPE "RepositoryIndexJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

ALTER TABLE "Workspace"
ADD COLUMN "autoIndexOnNewCommit" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "skipBuiltIns" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "exclusionPatterns" TEXT NOT NULL DEFAULT '',
ADD COLUMN "historyRetentionDays" INTEGER NOT NULL DEFAULT 90;

ALTER TABLE "Repository"
ADD COLUMN "trackedBranchOverride" TEXT,
ADD COLUMN "autoIndexOverride" BOOLEAN,
ADD COLUMN "exclusionPatternsOverride" TEXT,
ADD COLUMN "syncUserId" TEXT,
ADD COLUMN "headEtag" TEXT,
ADD COLUMN "lastCheckedHeadSha" TEXT,
ADD COLUMN "lastHeadCheckAt" TIMESTAMP(3);

CREATE TABLE "RepositoryIndexJob" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "requestedByUserId" TEXT,
    "batchId" TEXT,
    "kind" "RepositoryIndexJobKind" NOT NULL,
    "status" "RepositoryIndexJobStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RepositoryIndexJob_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Repository_syncUserId_idx" ON "Repository"("syncUserId");
CREATE INDEX "RepositoryIndexJob_status_availableAt_idx" ON "RepositoryIndexJob"("status", "availableAt");
CREATE INDEX "RepositoryIndexJob_workspaceId_batchId_status_idx" ON "RepositoryIndexJob"("workspaceId", "batchId", "status");
CREATE INDEX "RepositoryIndexJob_repositoryId_createdAt_idx" ON "RepositoryIndexJob"("repositoryId", "createdAt");
CREATE UNIQUE INDEX "RepositoryIndexJob_one_active_per_repository_idx"
ON "RepositoryIndexJob"("repositoryId")
WHERE "status" IN ('PENDING', 'PROCESSING');

ALTER TABLE "Repository"
ADD CONSTRAINT "Repository_syncUserId_fkey"
FOREIGN KEY ("syncUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "RepositoryIndexJob"
ADD CONSTRAINT "RepositoryIndexJob_workspaceId_fkey"
FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "RepositoryIndexJob_repositoryId_workspaceId_fkey"
FOREIGN KEY ("repositoryId", "workspaceId") REFERENCES "Repository"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "RepositoryIndexJob_requestedByUserId_fkey"
FOREIGN KEY ("requestedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
