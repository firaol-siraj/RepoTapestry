CREATE TYPE "WorkspaceLandingPage" AS ENUM (
  'OVERVIEW',
  'REPOSITORIES',
  'CODE_SEARCH',
  'ARCHITECTURE',
  'EVOLUTION',
  'INVESTIGATIONS'
);

ALTER TABLE "Workspace"
  ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "defaultLandingPage" "WorkspaceLandingPage" NOT NULL DEFAULT 'OVERVIEW',
  ADD COLUMN "defaultRepositoryId" TEXT;

-- Existing slugs are already non-null. Resolve any historical case-only
-- duplicates before adding the case-insensitive unique index.
DO $$
DECLARE
  collision RECORD;
  candidate TEXT;
  suffix INTEGER;
BEGIN
  FOR collision IN
    SELECT "id", lower("slug") AS normalized_slug
    FROM (
      SELECT
        "id",
        "slug",
        row_number() OVER (PARTITION BY lower("slug") ORDER BY "createdAt", "id") AS duplicate_rank
      FROM "Workspace"
    ) AS ranked
    WHERE duplicate_rank > 1
    ORDER BY "id"
  LOOP
    suffix := 2;
    candidate := collision.normalized_slug || '-' || suffix::TEXT;
    WHILE EXISTS (
      SELECT 1 FROM "Workspace"
      WHERE "id" <> collision."id" AND lower("slug") = candidate
    ) LOOP
      suffix := suffix + 1;
      candidate := collision.normalized_slug || '-' || suffix::TEXT;
    END LOOP;
    UPDATE "Workspace" SET "slug" = candidate WHERE "id" = collision."id";
  END LOOP;
END $$;

CREATE UNIQUE INDEX "Workspace_slug_lower_key" ON "Workspace" (lower("slug"));
CREATE UNIQUE INDEX "Workspace_defaultRepositoryId_id_key"
  ON "Workspace" ("defaultRepositoryId", "id");

ALTER TABLE "Workspace"
  ADD CONSTRAINT "Workspace_defaultRepositoryId_id_fkey"
  FOREIGN KEY ("defaultRepositoryId", "id")
  REFERENCES "Repository" ("id", "workspaceId")
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

CREATE TABLE "WorkspaceSnapshotCleanupTask" (
  "id" TEXT NOT NULL,
  "storageKeys" TEXT[] NOT NULL,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "WorkspaceSnapshotCleanupTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WorkspaceSnapshotCleanupTask_completedAt_nextAttemptAt_idx"
  ON "WorkspaceSnapshotCleanupTask" ("completedAt", "nextAttemptAt");
