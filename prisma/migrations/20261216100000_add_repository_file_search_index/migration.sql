-- Enable pg_trgm for fast substring and regex candidate filtering
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Track content indexing freshness independently of AST/graph snapshots
ALTER TABLE "Repository"
  ADD COLUMN "contentIndexedAt" TIMESTAMP(3),
  ADD COLUMN "contentCommitSha" TEXT;

-- Store indexed text source files (<= 512 KB, binaries/lockfiles/minified excluded)
CREATE TABLE "RepositoryFile" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepositoryFile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RepositoryFile_repositoryId_filePath_key" ON "RepositoryFile"("repositoryId", "filePath");
CREATE INDEX "RepositoryFile_repositoryId_language_idx" ON "RepositoryFile"("repositoryId", "language");
CREATE INDEX "RepositoryFile_updatedAt_idx" ON "RepositoryFile"("updatedAt");
CREATE INDEX "RepositoryFile_content_trgm_idx" ON "RepositoryFile" USING GIN ("content" gin_trgm_ops);
CREATE INDEX "RepositoryFile_filePath_trgm_idx" ON "RepositoryFile" USING GIN ("filePath" gin_trgm_ops);

ALTER TABLE "RepositoryFile"
  ADD CONSTRAINT "RepositoryFile_repositoryId_fkey"
  FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
