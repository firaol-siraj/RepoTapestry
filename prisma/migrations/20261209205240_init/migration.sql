-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "WorkspaceRole" AS ENUM ('OWNER', 'ADMIN', 'MEMBER');

-- CreateEnum
CREATE TYPE "RepositoryProvider" AS ENUM ('GITHUB');

-- CreateEnum
CREATE TYPE "RepositoryVisibility" AS ENUM ('PUBLIC', 'PRIVATE', 'INTERNAL');

-- CreateEnum
CREATE TYPE "IndexingStatus" AS ENUM ('PENDING', 'INDEXING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "GraphNodeKind" AS ENUM ('FILE', 'MODULE', 'NAMESPACE', 'CLASS', 'INTERFACE', 'STRUCT', 'ENUM', 'FUNCTION', 'METHOD', 'VARIABLE', 'CONSTANT', 'TYPE_ALIAS', 'PROPERTY');

-- CreateEnum
CREATE TYPE "GraphEdgeType" AS ENUM ('IMPORTS', 'CALLS', 'EXTENDS', 'IMPLEMENTS', 'DEPENDS_ON', 'CONTAINS', 'REFERENCES');

-- CreateEnum
CREATE TYPE "GraphEntityType" AS ENUM ('NODE', 'EDGE');

-- CreateEnum
CREATE TYPE "GraphChangeType" AS ENUM ('ADDED', 'MODIFIED', 'DELETED');

-- CreateEnum
CREATE TYPE "InvestigationStatus" AS ENUM ('OPEN', 'PROCESSING', 'ANSWERED', 'FAILED');

-- CreateEnum
CREATE TYPE "InvestigationMessageRole" AS ENUM ('USER', 'ASSISTANT', 'SYSTEM');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "avatarUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceMember" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "WorkspaceRole" NOT NULL DEFAULT 'MEMBER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Repository" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" "RepositoryProvider" NOT NULL DEFAULT 'GITHUB',
    "externalId" TEXT,
    "owner" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "defaultBranch" TEXT NOT NULL DEFAULT 'main',
    "visibility" "RepositoryVisibility" NOT NULL DEFAULT 'PRIVATE',
    "indexingStatus" "IndexingStatus" NOT NULL DEFAULT 'PENDING',
    "currentRevisionId" TEXT,
    "lastIndexedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Repository_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepositoryRevision" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "branch" TEXT,
    "message" TEXT,
    "authorName" TEXT,
    "authorEmail" TEXT,
    "committedAt" TIMESTAMP(3),
    "indexingStatus" "IndexingStatus" NOT NULL DEFAULT 'PENDING',
    "indexedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepositoryRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GraphNode" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "externalKey" TEXT NOT NULL,
    "kind" "GraphNodeKind" NOT NULL,
    "name" TEXT NOT NULL,
    "qualifiedName" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "startLine" INTEGER,
    "endLine" INTEGER,
    "startColumn" INTEGER,
    "endColumn" INTEGER,
    "signature" TEXT,
    "contentHash" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GraphNode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GraphEdge" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "sourceNodeId" TEXT NOT NULL,
    "targetNodeId" TEXT NOT NULL,
    "type" "GraphEdgeType" NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GraphEdge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GraphChange" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "nodeId" TEXT,
    "entityType" "GraphEntityType" NOT NULL DEFAULT 'NODE',
    "entityKey" TEXT NOT NULL,
    "changeType" "GraphChangeType" NOT NULL,
    "beforeState" JSONB,
    "afterState" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GraphChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GraphSnapshot" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'json',
    "checksum" TEXT,
    "nodeCount" INTEGER NOT NULL,
    "edgeCount" INTEGER NOT NULL,
    "byteSize" BIGINT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GraphSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Investigation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "revisionId" TEXT,
    "createdById" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "InvestigationStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Investigation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvestigationMessage" (
    "id" TEXT NOT NULL,
    "investigationId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "role" "InvestigationMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "provider" TEXT,
    "model" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "requestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvestigationMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvestigationEvidence" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "revisionId" TEXT,
    "graphNodeId" TEXT,
    "filePath" TEXT NOT NULL,
    "startLine" INTEGER,
    "endLine" INTEGER,
    "contentHash" TEXT,
    "excerpt" TEXT,
    "relevanceScore" DOUBLE PRECISION,
    "relevanceReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvestigationEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");

-- CreateIndex
CREATE INDEX "WorkspaceMember_userId_idx" ON "WorkspaceMember"("userId");

-- CreateIndex
CREATE INDEX "WorkspaceMember_workspaceId_role_idx" ON "WorkspaceMember"("workspaceId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceMember_workspaceId_userId_key" ON "WorkspaceMember"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "Repository_workspaceId_indexingStatus_idx" ON "Repository"("workspaceId", "indexingStatus");

-- CreateIndex
CREATE INDEX "Repository_fullName_idx" ON "Repository"("fullName");

-- CreateIndex
CREATE UNIQUE INDEX "Repository_id_workspaceId_key" ON "Repository"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Repository_currentRevisionId_id_key" ON "Repository"("currentRevisionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Repository_workspaceId_provider_fullName_key" ON "Repository"("workspaceId", "provider", "fullName");

-- CreateIndex
CREATE UNIQUE INDEX "Repository_workspaceId_provider_externalId_key" ON "Repository"("workspaceId", "provider", "externalId");

-- CreateIndex
CREATE INDEX "RepositoryRevision_repositoryId_indexingStatus_idx" ON "RepositoryRevision"("repositoryId", "indexingStatus");

-- CreateIndex
CREATE INDEX "RepositoryRevision_repositoryId_committedAt_idx" ON "RepositoryRevision"("repositoryId", "committedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RepositoryRevision_id_repositoryId_key" ON "RepositoryRevision"("id", "repositoryId");

-- CreateIndex
CREATE UNIQUE INDEX "RepositoryRevision_repositoryId_commitSha_key" ON "RepositoryRevision"("repositoryId", "commitSha");

-- CreateIndex
CREATE INDEX "GraphNode_repositoryId_filePath_idx" ON "GraphNode"("repositoryId", "filePath");

-- CreateIndex
CREATE INDEX "GraphNode_repositoryId_kind_idx" ON "GraphNode"("repositoryId", "kind");

-- CreateIndex
CREATE INDEX "GraphNode_repositoryId_name_idx" ON "GraphNode"("repositoryId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "GraphNode_id_repositoryId_key" ON "GraphNode"("id", "repositoryId");

-- CreateIndex
CREATE UNIQUE INDEX "GraphNode_repositoryId_externalKey_key" ON "GraphNode"("repositoryId", "externalKey");

-- CreateIndex
CREATE INDEX "GraphEdge_repositoryId_type_idx" ON "GraphEdge"("repositoryId", "type");

-- CreateIndex
CREATE INDEX "GraphEdge_repositoryId_sourceNodeId_type_idx" ON "GraphEdge"("repositoryId", "sourceNodeId", "type");

-- CreateIndex
CREATE INDEX "GraphEdge_repositoryId_targetNodeId_type_idx" ON "GraphEdge"("repositoryId", "targetNodeId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "GraphEdge_repositoryId_sourceNodeId_targetNodeId_type_key" ON "GraphEdge"("repositoryId", "sourceNodeId", "targetNodeId", "type");

-- CreateIndex
CREATE INDEX "GraphChange_revisionId_changeType_idx" ON "GraphChange"("revisionId", "changeType");

-- CreateIndex
CREATE INDEX "GraphChange_repositoryId_entityKey_idx" ON "GraphChange"("repositoryId", "entityKey");

-- CreateIndex
CREATE INDEX "GraphChange_nodeId_idx" ON "GraphChange"("nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "GraphChange_revisionId_entityType_entityKey_key" ON "GraphChange"("revisionId", "entityType", "entityKey");

-- CreateIndex
CREATE UNIQUE INDEX "GraphSnapshot_storageKey_key" ON "GraphSnapshot"("storageKey");

-- CreateIndex
CREATE INDEX "GraphSnapshot_repositoryId_createdAt_idx" ON "GraphSnapshot"("repositoryId", "createdAt");

-- CreateIndex
CREATE INDEX "GraphSnapshot_repositoryId_revisionId_idx" ON "GraphSnapshot"("repositoryId", "revisionId");

-- CreateIndex
CREATE INDEX "Investigation_workspaceId_status_updatedAt_idx" ON "Investigation"("workspaceId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "Investigation_repositoryId_status_updatedAt_idx" ON "Investigation"("repositoryId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "Investigation_repositoryId_createdAt_idx" ON "Investigation"("repositoryId", "createdAt");

-- CreateIndex
CREATE INDEX "Investigation_createdById_createdAt_idx" ON "Investigation"("createdById", "createdAt");

-- CreateIndex
CREATE INDEX "Investigation_revisionId_idx" ON "Investigation"("revisionId");

-- CreateIndex
CREATE UNIQUE INDEX "Investigation_id_repositoryId_key" ON "Investigation"("id", "repositoryId");

-- CreateIndex
CREATE INDEX "InvestigationMessage_requestId_idx" ON "InvestigationMessage"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "InvestigationMessage_id_repositoryId_key" ON "InvestigationMessage"("id", "repositoryId");

-- CreateIndex
CREATE UNIQUE INDEX "InvestigationMessage_investigationId_sequence_key" ON "InvestigationMessage"("investigationId", "sequence");

-- CreateIndex
CREATE INDEX "InvestigationEvidence_messageId_idx" ON "InvestigationEvidence"("messageId");

-- CreateIndex
CREATE INDEX "InvestigationEvidence_graphNodeId_idx" ON "InvestigationEvidence"("graphNodeId");

-- CreateIndex
CREATE INDEX "InvestigationEvidence_repositoryId_filePath_idx" ON "InvestigationEvidence"("repositoryId", "filePath");

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_currentRevisionId_id_fkey" FOREIGN KEY ("currentRevisionId", "id") REFERENCES "RepositoryRevision"("id", "repositoryId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepositoryRevision" ADD CONSTRAINT "RepositoryRevision_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphNode" ADD CONSTRAINT "GraphNode_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphEdge" ADD CONSTRAINT "GraphEdge_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphEdge" ADD CONSTRAINT "GraphEdge_sourceNodeId_repositoryId_fkey" FOREIGN KEY ("sourceNodeId", "repositoryId") REFERENCES "GraphNode"("id", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphEdge" ADD CONSTRAINT "GraphEdge_targetNodeId_repositoryId_fkey" FOREIGN KEY ("targetNodeId", "repositoryId") REFERENCES "GraphNode"("id", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphChange" ADD CONSTRAINT "GraphChange_revisionId_repositoryId_fkey" FOREIGN KEY ("revisionId", "repositoryId") REFERENCES "RepositoryRevision"("id", "repositoryId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphSnapshot" ADD CONSTRAINT "GraphSnapshot_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphSnapshot" ADD CONSTRAINT "GraphSnapshot_revisionId_repositoryId_fkey" FOREIGN KEY ("revisionId", "repositoryId") REFERENCES "RepositoryRevision"("id", "repositoryId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Investigation" ADD CONSTRAINT "Investigation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Investigation" ADD CONSTRAINT "Investigation_repositoryId_workspaceId_fkey" FOREIGN KEY ("repositoryId", "workspaceId") REFERENCES "Repository"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Investigation" ADD CONSTRAINT "Investigation_revisionId_repositoryId_fkey" FOREIGN KEY ("revisionId", "repositoryId") REFERENCES "RepositoryRevision"("id", "repositoryId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Investigation" ADD CONSTRAINT "Investigation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestigationMessage" ADD CONSTRAINT "InvestigationMessage_investigationId_repositoryId_fkey" FOREIGN KEY ("investigationId", "repositoryId") REFERENCES "Investigation"("id", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestigationEvidence" ADD CONSTRAINT "InvestigationEvidence_messageId_repositoryId_fkey" FOREIGN KEY ("messageId", "repositoryId") REFERENCES "InvestigationMessage"("id", "repositoryId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestigationEvidence" ADD CONSTRAINT "InvestigationEvidence_revisionId_repositoryId_fkey" FOREIGN KEY ("revisionId", "repositoryId") REFERENCES "RepositoryRevision"("id", "repositoryId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Custom PostgreSQL CHECK Constraints

ALTER TABLE "GraphNode"
  ADD CONSTRAINT "GraphNode_line_range_check"
  CHECK ("startLine" IS NULL OR "endLine" IS NULL OR "startLine" <= "endLine");

ALTER TABLE "InvestigationEvidence"
  ADD CONSTRAINT "InvestigationEvidence_line_range_check"
  CHECK ("startLine" IS NULL OR "endLine" IS NULL OR "startLine" <= "endLine");

ALTER TABLE "InvestigationMessage"
  ADD CONSTRAINT "InvestigationMessage_sequence_non_negative_check"
  CHECK ("sequence" >= 0);

ALTER TABLE "GraphSnapshot"
  ADD CONSTRAINT "GraphSnapshot_nodeCount_non_negative_check"
  CHECK ("nodeCount" >= 0);

ALTER TABLE "GraphSnapshot"
  ADD CONSTRAINT "GraphSnapshot_edgeCount_non_negative_check"
  CHECK ("edgeCount" >= 0);

ALTER TABLE "GraphSnapshot"
  ADD CONSTRAINT "GraphSnapshot_byteSize_non_negative_check"
  CHECK ("byteSize" IS NULL OR "byteSize" >= 0);
