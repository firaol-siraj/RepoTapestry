-- AlterEnum
ALTER TYPE "RepositoryIndexJobStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- CreateEnum
CREATE TYPE "RepositoryIndexJobPhase" AS ENUM (
  'QUEUED',
  'VALIDATING',
  'CLONING',
  'DISCOVERING',
  'PARSING',
  'PERSISTING',
  'COMPLETED',
  'FAILED',
  'CANCELLED'
);

-- AlterTable
ALTER TABLE "RepositoryIndexJob"
  ADD COLUMN "phase" "RepositoryIndexJobPhase" NOT NULL DEFAULT 'QUEUED',
  ADD COLUMN "requestedRef" TEXT,
  ADD COLUMN "totalFiles" INTEGER,
  ADD COLUMN "processedFiles" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "skippedFilesCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "truncated" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "commitSha" TEXT,
  ADD COLUMN "cancelRequestedAt" TIMESTAMP(3);
