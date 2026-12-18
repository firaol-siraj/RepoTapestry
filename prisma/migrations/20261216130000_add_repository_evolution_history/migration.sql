CREATE TYPE "EvolutionFileStatus" AS ENUM ('ADDED', 'MODIFIED', 'DELETED');
CREATE TYPE "EvolutionSymbolChangeType" AS ENUM ('ADDED', 'MODIFIED', 'DELETED');
CREATE TYPE "EvolutionDependencyChangeType" AS ENUM ('ADDED', 'REMOVED', 'UPDATED');
CREATE TYPE "EvolutionDataStatus" AS ENUM ('CHECKED', 'UNAVAILABLE');

CREATE TABLE "Commit" (
  "id" TEXT NOT NULL,
  "repositoryId" TEXT NOT NULL,
  "sha" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "authorName" TEXT,
  "authorLogin" TEXT,
  "committedAt" TIMESTAMP(3) NOT NULL,
  "parentShas" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "branchRefs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "additions" INTEGER NOT NULL DEFAULT 0,
  "deletions" INTEGER NOT NULL DEFAULT 0,
  "filesChangedCount" INTEGER NOT NULL DEFAULT 0,
  "dependencyStatus" "EvolutionDataStatus" NOT NULL DEFAULT 'UNAVAILABLE',
  "symbolStatus" "EvolutionDataStatus" NOT NULL DEFAULT 'UNAVAILABLE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Commit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Commit_id_repositoryId_key" ON "Commit"("id", "repositoryId");
CREATE UNIQUE INDEX "Commit_repositoryId_sha_key" ON "Commit"("repositoryId", "sha");
CREATE INDEX "Commit_repositoryId_committedAt_idx" ON "Commit"("repositoryId", "committedAt");
CREATE INDEX "Commit_repositoryId_authorLogin_idx" ON "Commit"("repositoryId", "authorLogin");
ALTER TABLE "Commit" ADD CONSTRAINT "Commit_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommitFile" (
  "id" TEXT NOT NULL,
  "commitId" TEXT NOT NULL,
  "repositoryId" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "previousPath" TEXT,
  "status" "EvolutionFileStatus" NOT NULL,
  "additions" INTEGER NOT NULL DEFAULT 0,
  "deletions" INTEGER NOT NULL DEFAULT 0,
  "moduleName" TEXT,
  "moduleLayer" TEXT,
  CONSTRAINT "CommitFile_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommitFile_commitId_path_key" ON "CommitFile"("commitId", "path");
CREATE INDEX "CommitFile_repositoryId_path_idx" ON "CommitFile"("repositoryId", "path");
CREATE INDEX "CommitFile_commitId_status_idx" ON "CommitFile"("commitId", "status");
ALTER TABLE "CommitFile" ADD CONSTRAINT "CommitFile_commitId_repositoryId_fkey" FOREIGN KEY ("commitId", "repositoryId") REFERENCES "Commit"("id", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommitSummary" (
  "id" TEXT NOT NULL,
  "commitId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommitSummary_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommitSummary_commitId_key" ON "CommitSummary"("commitId");
ALTER TABLE "CommitSummary" ADD CONSTRAINT "CommitSummary_commitId_fkey" FOREIGN KEY ("commitId") REFERENCES "Commit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommitSymbolChange" (
  "id" TEXT NOT NULL,
  "commitId" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "changeType" "EvolutionSymbolChangeType" NOT NULL,
  CONSTRAINT "CommitSymbolChange_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommitSymbolChange_commitId_path_name_kind_key" ON "CommitSymbolChange"("commitId", "path", "name", "kind");
CREATE INDEX "CommitSymbolChange_commitId_changeType_idx" ON "CommitSymbolChange"("commitId", "changeType");
ALTER TABLE "CommitSymbolChange" ADD CONSTRAINT "CommitSymbolChange_commitId_fkey" FOREIGN KEY ("commitId") REFERENCES "Commit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CommitDependencyChange" (
  "id" TEXT NOT NULL,
  "commitId" TEXT NOT NULL,
  "packageName" TEXT NOT NULL,
  "changeType" "EvolutionDependencyChangeType" NOT NULL,
  "beforeVersion" TEXT,
  "afterVersion" TEXT,
  "manifestPath" TEXT NOT NULL,
  CONSTRAINT "CommitDependencyChange_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommitDependencyChange_commitId_packageName_manifestPath_key" ON "CommitDependencyChange"("commitId", "packageName", "manifestPath");
CREATE INDEX "CommitDependencyChange_commitId_changeType_idx" ON "CommitDependencyChange"("commitId", "changeType");
ALTER TABLE "CommitDependencyChange" ADD CONSTRAINT "CommitDependencyChange_commitId_fkey" FOREIGN KEY ("commitId") REFERENCES "Commit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EvolutionSyncCursor" (
  "id" TEXT NOT NULL,
  "repositoryId" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "lastSyncedSha" TEXT,
  "oldestSyncedSha" TEXT,
  "etag" TEXT,
  "backfillComplete" BOOLEAN NOT NULL DEFAULT false,
  "backfillPage" INTEGER NOT NULL DEFAULT 1,
  "lastSyncedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EvolutionSyncCursor_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EvolutionSyncCursor_repositoryId_branch_key" ON "EvolutionSyncCursor"("repositoryId", "branch");
CREATE INDEX "EvolutionSyncCursor_repositoryId_updatedAt_idx" ON "EvolutionSyncCursor"("repositoryId", "updatedAt");
ALTER TABLE "EvolutionSyncCursor" ADD CONSTRAINT "EvolutionSyncCursor_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "RepositoryTag" (
  "id" TEXT NOT NULL,
  "repositoryId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "targetSha" TEXT NOT NULL,
  "targetCommittedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RepositoryTag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RepositoryTag_repositoryId_name_key" ON "RepositoryTag"("repositoryId", "name");
CREATE INDEX "RepositoryTag_repositoryId_targetCommittedAt_idx" ON "RepositoryTag"("repositoryId", "targetCommittedAt");
ALTER TABLE "RepositoryTag" ADD CONSTRAINT "RepositoryTag_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;
