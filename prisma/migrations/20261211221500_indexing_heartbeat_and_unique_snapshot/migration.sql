-- AlterTable
ALTER TABLE "Repository" ADD COLUMN     "indexingHeartbeatAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "GraphSnapshot_revisionId_key" ON "GraphSnapshot"("revisionId");
