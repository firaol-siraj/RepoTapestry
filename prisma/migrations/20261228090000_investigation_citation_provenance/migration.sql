ALTER TABLE "InvestigationCitation"
  ADD COLUMN "evidenceType" TEXT NOT NULL DEFAULT 'SOURCE',
  ADD COLUMN "relationship" JSONB;
