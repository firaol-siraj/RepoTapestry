import "server-only";
import { randomUUID } from "node:crypto";
import type { WorkspaceRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/lib/services/errors";
import { filterReadableRepositoriesForUser } from "@/lib/services/repository-access-service";
import { settingsWorkspaceSlugSchema } from "@/lib/validation/workspace-settings";
import { getWorkspaceDirectoryMode, workspaceInitial, workspaceSlugCandidate } from "@/lib/workspaces/directory-view";
import { z } from "zod";

const workspaceNameSchema = z
  .string()
  .transform((value) => value.trim().replace(/\s+/g, " "))
  .pipe(
    z.string()
      .min(2, "Enter a workspace name")
      .max(60, "Workspace names can be up to 60 characters")
      .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
        message: "Workspace name contains unsupported characters.",
      }),
  );

export const createDirectoryWorkspaceSchema = z.object({
  name: workspaceNameSchema,
  slug: settingsWorkspaceSlugSchema,
}).strict();

export type WorkspaceDirectoryCreateInput = z.infer<typeof createDirectoryWorkspaceSchema>;

export interface WorkspaceDirectoryRow {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
  memberCount: number;
  repositoryCount: number | null;
  lastActiveAt: string | null;
}

export interface WorkspaceDirectoryInvitation {
  id: string;
  workspaceName: string;
  workspaceInitial: string;
  inviterName: string;
  role: WorkspaceRole;
  expiresAt: string;
}

export interface WorkspaceDirectoryData {
  renderedAt: string;
  mode: "first-run" | "returning";
  viewer: { name: string };
  workspaces: WorkspaceDirectoryRow[];
  invitations: WorkspaceDirectoryInvitation[];
  lastUsedWorkspaceId: string | null;
}

export class WorkspaceSlugTakenError extends ServiceError {
  readonly suggestion: string | null;

  constructor(suggestion: string | null) {
    super(
      "CONFLICT",
      409,
      suggestion
        ? `This URL is already taken. Try ${suggestion}`
        : "This URL is already taken.",
      "slug",
    );
    this.name = "WorkspaceSlugTakenError";
    this.suggestion = suggestion;
  }
}

function safeDisplayName(name: string | null, email: string): string {
  const trimmed = name?.trim();
  return trimmed || email.split("@")[0] || "Workspace member";
}

function workspaceSort(a: WorkspaceDirectoryRow, b: WorkspaceDirectoryRow): number {
  if (a.lastActiveAt && b.lastActiveAt) {
    const activityOrder = Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt);
    if (activityOrder !== 0) return activityOrder;
  } else if (a.lastActiveAt) {
    return -1;
  } else if (b.lastActiveAt) {
    return 1;
  }
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

export async function getWorkspaceDirectoryForUser(
  actorUserId: string,
  db: typeof prisma = prisma,
  options: { now?: Date; activeWorkspaceId?: string | null } = {},
): Promise<WorkspaceDirectoryData> {
  const now = options.now ?? new Date();
  const [viewer, memberships] = await Promise.all([
    db.user.findUnique({
      where: { id: actorUserId },
      select: { id: true, name: true, email: true, emailVerified: true },
    }),
    db.workspace.findMany({
      where: { members: { some: { userId: actorUserId } } },
      select: {
        id: true,
        name: true,
        slug: true,
        members: {
          where: { userId: actorUserId },
          select: { role: true, lastActiveAt: true },
        },
        _count: { select: { members: true } },
      },
    }),
  ]);

  if (!viewer) throw new ServiceError("NOT_FOUND", 404, "Account not found.");

  const pendingRows = viewer.emailVerified
    ? await db.workspaceInvitation.findMany({
        where: {
          emailNormalized: viewer.email.trim().toLowerCase(),
          status: "PENDING",
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        select: {
          id: true,
          workspaceId: true,
          invitedById: true,
          role: true,
          expiresAt: true,
          workspace: { select: { name: true } },
          invitedBy: { select: { name: true, email: true } },
        },
        orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }],
      })
    : [];

  const invitePairs = pendingRows
    .filter((invitation) => invitation.invitedById !== null)
    .map((invitation) => ({ workspaceId: invitation.workspaceId, userId: invitation.invitedById! }));
  const inviterMemberships = invitePairs.length
    ? await db.workspaceMember.findMany({ where: { OR: invitePairs }, select: { workspaceId: true, userId: true } })
    : [];
  const inviterMembershipKeys = new Set(inviterMemberships.map((membership) => `${membership.workspaceId}:${membership.userId}`));

  const workspaceIds = memberships.map((workspace) => workspace.id);
  const [repositoryRows, githubAccount] = workspaceIds.length
    ? await Promise.all([
        db.repository.findMany({
          where: { workspaceId: { in: workspaceIds } },
          select: { id: true, workspaceId: true, owner: true, name: true, fullName: true, externalId: true },
        }),
        db.account.findFirst({ where: { userId: actorUserId, providerId: "github" }, select: { id: true } }),
      ])
    : [[], null];

  const repositoriesByWorkspace = new Map<string, typeof repositoryRows>();
  for (const repository of repositoryRows) {
    const items = repositoriesByWorkspace.get(repository.workspaceId) ?? [];
    items.push(repository);
    repositoriesByWorkspace.set(repository.workspaceId, items);
  }

  const workspaces = await Promise.all(memberships.map(async (workspace) => {
    const candidates = repositoriesByWorkspace.get(workspace.id) ?? [];
    let repositoryCount: number | null = candidates.length === 0 ? 0 : null;
    if (githubAccount && candidates.length > 0) {
      const access = await filterReadableRepositoriesForUser(actorUserId, candidates, { cacheOnly: true });
      if (access.cacheComplete) repositoryCount = access.repositories.length;
    }
    return {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      role: workspace.members[0]?.role ?? "MEMBER",
      memberCount: workspace._count.members,
      repositoryCount,
      lastActiveAt: workspace.members[0]?.lastActiveAt?.toISOString() ?? null,
    } satisfies WorkspaceDirectoryRow;
  }));
  const storedActive = options.activeWorkspaceId && workspaces.some((workspace) => workspace.id === options.activeWorkspaceId)
    ? options.activeWorkspaceId
    : null;
  const activitySorted = [...workspaces]
    .filter((workspace) => workspace.lastActiveAt !== null)
    .sort(workspaceSort);
  const newest = activitySorted[0];
  const nextNewest = activitySorted[1];
  const inferredActive = newest && (!nextNewest || Date.parse(newest.lastActiveAt!) > Date.parse(nextNewest.lastActiveAt!) + 1)
    ? newest.id
    : null;
  const lastUsedWorkspaceId = storedActive ?? inferredActive;
  workspaces.sort((a, b) => {
    if (a.id === lastUsedWorkspaceId) return -1;
    if (b.id === lastUsedWorkspaceId) return 1;
    return workspaceSort(a, b);
  });

  const invitations: WorkspaceDirectoryInvitation[] = pendingRows.map((invitation) => ({
    id: invitation.id,
    workspaceName: invitation.workspace.name,
    workspaceInitial: workspaceInitial(invitation.workspace.name),
    inviterName: invitation.invitedBy && invitation.invitedById && inviterMembershipKeys.has(`${invitation.workspaceId}:${invitation.invitedById}`)
      ? safeDisplayName(invitation.invitedBy.name, invitation.invitedBy.email ?? "")
      : "A teammate",
    role: invitation.role,
    expiresAt: invitation.expiresAt.toISOString(),
  }));

  return {
    renderedAt: now.toISOString(),
    mode: getWorkspaceDirectoryMode(workspaces.length, invitations.length),
    viewer: { name: safeDisplayName(viewer.name, viewer.email) },
    workspaces,
    invitations,
    lastUsedWorkspaceId,
  };
}

export async function suggestAvailableWorkspaceSlug(
  slug: string,
  db: typeof prisma = prisma,
): Promise<string | null> {
  for (let suffix = 2; suffix <= 12; suffix += 1) {
    const candidate = workspaceSlugCandidate(slug, suffix);
    if (settingsWorkspaceSlugSchema.safeParse(candidate).success && !(await db.workspace.findUnique({ where: { slug: candidate }, select: { id: true } }))) {
      return candidate;
    }
  }
  return null;
}

export async function checkDirectoryWorkspaceSlug(
  rawSlug: string,
  db: typeof prisma = prisma,
): Promise<{ valid: boolean; available: boolean; message?: string; suggestion?: string }> {
  const parsed = settingsWorkspaceSlugSchema.safeParse(rawSlug);
  if (!parsed.success) {
    return {
      valid: false,
      available: false,
      message: parsed.error.issues[0]?.message ?? "Use lowercase letters, numbers and hyphens.",
    };
  }
  const existing = await db.workspace.findUnique({ where: { slug: parsed.data }, select: { id: true } });
  if (!existing) return { valid: true, available: true };
  const suggestion = await suggestAvailableWorkspaceSlug(parsed.data, db);
  return { valid: true, available: false, ...(suggestion ? { suggestion } : {}) };
}

export async function createWorkspaceFromDirectory(
  actorUserId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
  now = new Date(),
) {
  const input = createDirectoryWorkspaceSchema.parse(rawInput);

  try {
    const workspace = await db.$transaction(async (tx) => {
      // Advisory lock returns PostgreSQL `void`; executeRaw avoids trying to
      // deserialize that result while still holding the lock for this tx.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace-create:${actorUserId}`}, 0))`;
      const ownedCount = await tx.workspaceMember.count({ where: { userId: actorUserId, role: "OWNER" } });
      if (ownedCount >= 10) {
        throw new ServiceError("RATE_LIMITED", 429, "You can own up to 10 workspaces.");
      }
      const recentlyCreatedCount = await tx.workspaceAuditLog.count({
        where: { actorUserId, action: "WORKSPACE_CREATED", createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } },
      });
      if (recentlyCreatedCount >= 5) {
        throw new ServiceError("RATE_LIMITED", 429, "You can create up to 5 workspaces per hour. Try again later.");
      }
      const created = await tx.workspace.create({ data: { id: randomUUID(), name: input.name, slug: input.slug } });
      await tx.workspaceMember.create({
        data: { id: randomUUID(), workspaceId: created.id, userId: actorUserId, role: "OWNER", lastActiveAt: now },
      });
      await tx.workspaceAuditLog.create({
        data: { id: randomUUID(), workspaceId: created.id, actorUserId, action: "WORKSPACE_CREATED", affectedCount: 1 },
      });
      return created;
    });

    const [githubAccount, indexedRepositoryCount] = await Promise.all([
      db.account.findFirst({ where: { userId: actorUserId, providerId: "github" }, select: { id: true } }),
      db.repository.count({ where: { workspaceId: workspace.id, contentCommitSha: { not: null } } }),
    ]);
    const redirectTo = githubAccount && indexedRepositoryCount > 0
      ? `/dashboard?workspace=${encodeURIComponent(workspace.id)}`
      : `/dashboard/settings/github?workspace=${encodeURIComponent(workspace.id)}`;
    return {
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        role: "OWNER" as const,
        memberCount: 1,
        repositoryCount: 0,
        lastActiveAt: now.toISOString(),
      },
      redirectTo,
    };
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw new WorkspaceSlugTakenError(await suggestAvailableWorkspaceSlug(input.slug, db));
    }
    throw error;
  }
}

export async function openWorkspaceForUser(
  actorUserId: string,
  workspaceId: string,
  db: typeof prisma = prisma,
  now = new Date(),
): Promise<string> {
  const membership = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorUserId } },
    select: { workspaceId: true },
  });
  if (!membership) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  await db.workspaceMember.updateMany({
    where: {
      workspaceId,
      userId: actorUserId,
      OR: [{ lastActiveAt: null }, { lastActiveAt: { lte: new Date(now.getTime() - 5 * 60_000) } }],
    },
    data: { lastActiveAt: now },
  });
  return `/dashboard?workspace=${encodeURIComponent(workspaceId)}`;
}
