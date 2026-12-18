-- Additive migration for AI Investigations structured reports & streaming
ALTER TYPE "InvestigationStatus" ADD VALUE IF NOT EXISTS 'QUEUED';
ALTER TYPE "InvestigationStatus" ADD VALUE IF NOT EXISTS 'RETRIEVING';
ALTER TYPE "InvestigationStatus" ADD VALUE IF NOT EXISTS 'REASONING';
ALTER TYPE "InvestigationStatus" ADD VALUE IF NOT EXISTS 'VERIFYING';
ALTER TYPE "InvestigationStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

ALTER TABLE "Investigation"
  ADD COLUMN IF NOT EXISTS "parentId" TEXT,
  ADD COLUMN IF NOT EXISTS "scope" TEXT,
  ADD COLUMN IF NOT EXISTS "branch" TEXT,
  ADD COLUMN IF NOT EXISTS "commitSha" TEXT,
  ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT,
  ADD COLUMN IF NOT EXISTS "stage" TEXT NOT NULL DEFAULT 'queued',
  ADD COLUMN IF NOT EXISTS "retrievedFileCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "retrievedLineCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "modelProvider" TEXT,
  ADD COLUMN IF NOT EXISTS "modelName" TEXT,
  ADD COLUMN IF NOT EXISTS "inputTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "outputTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "errorMessage" TEXT,
  ADD COLUMN IF NOT EXISTS "shortAnswer" JSONB,
  ADD COLUMN IF NOT EXISTS "suggestedFollowUps" JSONB,
  ADD COLUMN IF NOT EXISTS "searchesRun" JSONB,
  ADD COLUMN IF NOT EXISTS "droppedClaims" JSONB,
  ADD COLUMN IF NOT EXISTS "evidenceChanged" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS "Investigation_createdById_idempotencyKey_key" ON "Investigation"("createdById", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "Investigation_parentId_idx" ON "Investigation"("parentId");

ALTER TABLE "Investigation"
  ADD CONSTRAINT "Investigation_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "Investigation"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "InvestigationStep" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "phase" TEXT NOT NULL,
  "order" INTEGER NOT NULL,
  "heading" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "citationIndices" INTEGER[],
  "resolved" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "InvestigationStep_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "InvestigationStep_investigationId_order_idx" ON "InvestigationStep"("investigationId", "order");
ALTER TABLE "InvestigationStep" ADD CONSTRAINT "InvestigationStep_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "InvestigationCitation" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "index" INTEGER NOT NULL,
  "filePath" TEXT NOT NULL,
  "startLine" INTEGER NOT NULL,
  "endLine" INTEGER NOT NULL,
  "commitSha" TEXT,
  "symbol" TEXT,
  "snippet" TEXT NOT NULL,
  "contentHash" TEXT,
  "verificationStatus" TEXT NOT NULL DEFAULT 'RESOLVED',
  "changed" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvestigationCitation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "InvestigationCitation_investigationId_index_key" ON "InvestigationCitation"("investigationId", "index");
CREATE INDEX IF NOT EXISTS "InvestigationCitation_investigationId_idx" ON "InvestigationCitation"("investigationId");
ALTER TABLE "InvestigationCitation" ADD CONSTRAINT "InvestigationCitation_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "InvestigationMarker" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "searches" TEXT[],
  CONSTRAINT "InvestigationMarker_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "InvestigationMarker_investigationId_idx" ON "InvestigationMarker"("investigationId");
ALTER TABLE "InvestigationMarker" ADD CONSTRAINT "InvestigationMarker_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
