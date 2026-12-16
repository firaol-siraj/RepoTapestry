import "server-only";
import type { InvestigationMessageRole, InvestigationStatus } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import {
  canUserReadRepository,
  type RepositoryAccessDeps,
} from "@/lib/services/repository-access-service";
import { requireWorkspaceMembership } from "@/lib/services/workspace-service";

export interface InvestigationEvidenceDetail {
  readonly id: string;
  readonly filePath: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly excerpt: string | null;
  readonly relevanceReason: string | null;
}

export interface InvestigationMessageDetail {
  readonly id: string;
  readonly role: InvestigationMessageRole;
  readonly content: string;
  readonly createdAt: string;
  readonly evidence: readonly InvestigationEvidenceDetail[];
}

export interface InvestigationDetail {
  readonly id: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly repositoryFullName: string;
  readonly title: string;
  readonly status: InvestigationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: readonly InvestigationMessageDetail[];
}

export interface GetInvestigationDeps extends RepositoryAccessDeps {
  readonly db?: typeof prisma;
}

export async function getInvestigationForWorkspace(
  actorUserId: string,
  workspaceId: string,
  investigationId: string,
  deps: GetInvestigationDeps = {},
): Promise<InvestigationDetail> {
  const db = deps.db ?? prisma;
  await requireWorkspaceMembership(db, actorUserId, workspaceId);

  const investigation = await db.investigation.findFirst({
    where: { id: investigationId, workspaceId },
    select: {
      id: true,
      workspaceId: true,
      repositoryId: true,
      title: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      repository: {
        select: {
          id: true,
          owner: true,
          name: true,
          fullName: true,
          externalId: true,
        },
      },
      messages: {
        orderBy: { sequence: "asc" },
        select: {
          id: true,
          role: true,
          content: true,
          createdAt: true,
          evidence: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              filePath: true,
              startLine: true,
              endLine: true,
              excerpt: true,
              relevanceReason: true,
            },
          },
        },
      },
    },
  });

  if (!investigation) {
    throw new ServiceError("NOT_FOUND", 404, "Investigation not found.");
  }

  const access = await canUserReadRepository(
    actorUserId,
    investigation.repository,
    deps,
  );
  if (!access.allowed) {
    throw new ServiceError("NOT_FOUND", 404, "Investigation not found.");
  }

  return {
    id: investigation.id,
    workspaceId: investigation.workspaceId,
    repositoryId: investigation.repositoryId,
    repositoryFullName: investigation.repository.fullName,
    title: investigation.title,
    status: investigation.status,
    createdAt: investigation.createdAt.toISOString(),
    updatedAt: investigation.updatedAt.toISOString(),
    messages: investigation.messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      createdAt: message.createdAt.toISOString(),
      evidence: message.evidence,
    })),
  };
}
