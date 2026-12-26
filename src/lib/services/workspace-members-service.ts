import "server-only";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { WorkspaceRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { ServiceError } from "@/lib/services/errors";
import { createInvitationEmailSender } from "@/lib/services/invitation-email-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import { lockWorkspaceForMutation, type PrismaExecutor } from "@/lib/services/workspace-service";
import { can } from "@/lib/settings/permissions";
import { transferOwnershipSchema } from "@/lib/validation/workspace";
import {
  createInvitationSchema,
  memberDirectoryQuerySchema,
} from "@/lib/validation/workspace-members";

const PAGE_SIZE = 50;
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

export interface MemberDirectoryRow {
  id: string;
  userId: string;
  name: string;
  email: string | null;
  role: WorkspaceRole;
  joinedAt: string;
  lastActiveAt: string | null;
  avatarUrl: string | null;
}

export interface InvitationDirectoryRow {
  id: string;
  email: string | null;
  role: Exclude<WorkspaceRole, "OWNER">;
  status: "PENDING" | "EXPIRED" | "REVOKED";
  createdAt: string;
  expiresAt: string;
}

export interface InvitationDirectoryQuery {
  cursor?: string;
}

function normalizedEmail(email: string): string {
  return email.trim().toLowerCase();
}

function emailHash(email: string): string {
  return createHmac("sha256", getServerEnv().betterAuthSecret)
    .update(normalizedEmail(email))
    .digest("hex");
}

export function hashWorkspaceInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateWorkspaceInvitationToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Returns only the invited address for a valid bearer token, to prefill auth forms. */
export async function getWorkspaceInvitationEmailByToken(token: string, db: typeof prisma = prisma): Promise<string | null> {
  if (token.length < 32 || token.length > 128) return null;
  const invitation = await db.workspaceInvitation.findUnique({
    where: { tokenHash: hashWorkspaceInvitationToken(token) },
    select: { emailNormalized: true, status: true, expiresAt: true },
  });
  if (!invitation || invitation.status !== "PENDING" || invitation.expiresAt <= new Date()) return null;
  return invitation.emailNormalized;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function asMemberRow(member: {
  id: string;
  userId: string;
  role: WorkspaceRole;
  createdAt: Date;
  lastActiveAt: Date | null;
  user: { id: string; name: string | null; email: string; avatarUrl: string | null };
}, showEmail: boolean): MemberDirectoryRow {
  return {
    id: member.id,
    userId: member.userId,
    name: member.user.name?.trim() || member.user.email.split("@")[0] || "Workspace member",
    email: showEmail ? member.user.email : null,
    role: member.role,
    joinedAt: member.createdAt.toISOString(),
    lastActiveAt: member.lastActiveAt?.toISOString() ?? null,
    avatarUrl: member.user.avatarUrl,
  };
}

export async function getMembersSettingsData(
  actorUserId: string,
  workspaceId: string,
  db: PrismaExecutor = prisma,
) {
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "VIEW_SETTINGS");
  const [workspace, user, members, pendingInvitationCount] = await Promise.all([
    db.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true, slug: true } }),
    db.user.findUnique({ where: { id: actorUserId }, select: { id: true, name: true, email: true } }),
    db.workspaceMember.findMany({
      where: { workspaceId },
      take: PAGE_SIZE,
      orderBy: [{ role: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } },
    }),
    db.workspaceInvitation.count({ where: { workspaceId, status: "PENDING", expiresAt: { gt: new Date() } } }),
  ]);
  if (!workspace || !user) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  const memberCount = await db.workspaceMember.count({ where: { workspaceId } });
  const invitations = await db.workspaceInvitation.findMany({
    where: { workspaceId, status: { in: ["PENDING", "EXPIRED", "REVOKED"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE,
    select: { id: true, emailNormalized: true, role: true, status: true, createdAt: true, expiresAt: true },
  });
  const canSeeEmails = actor.role !== "MEMBER";
  return {
    workspace: { ...workspace, role: actor.role },
    viewer: { userId: user.id, name: user.name?.trim() || user.email.split("@")[0] || "Developer", email: user.email },
    members: members.map((member) => asMemberRow(member, canSeeEmails)),
    memberCount,
    nextCursor: members.length === PAGE_SIZE ? members.at(-1)?.id ?? null : null,
    invitations: invitations.filter((invitation) => invitation.status !== "ACCEPTED").map((invitation) => ({
      id: invitation.id,
      email: canSeeEmails ? invitation.emailNormalized : null,
      role: invitation.role as Exclude<WorkspaceRole, "OWNER">,
      status: invitation.status === "PENDING"
        ? invitation.expiresAt <= new Date() ? "EXPIRED" as const : "PENDING" as const
        : invitation.status === "EXPIRED" ? "EXPIRED" as const : "REVOKED" as const,
      createdAt: invitation.createdAt.toISOString(),
      expiresAt: invitation.expiresAt.toISOString(),
    })),
    pendingInvitationCount,
    invitationNextCursor: invitations.length === PAGE_SIZE ? invitations.at(-1)?.id ?? null : null,
    emailConfigured: Boolean(getServerEnv().email),
    canManageInvitations: can(actor.role, "MANAGE_INVITATIONS"),
    canManageRoles: can(actor.role, "MANAGE_MEMBER_ROLES"),
    canRemoveMembers: can(actor.role, "REMOVE_MEMBERS"),
    canTransferOwnership: can(actor.role, "TRANSFER_OWNERSHIP"),
  };
}

export async function listWorkspaceMemberDirectory(
  actorUserId: string,
  workspaceId: string,
  rawQuery: unknown,
  db: PrismaExecutor = prisma,
) {
  const query = memberDirectoryQuerySchema.parse(rawQuery);
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "VIEW_SETTINGS");
  const canSeeEmails = actor.role !== "MEMBER";
  const escaped = escapeLikePattern(query.q ?? "");
  const where = {
    workspaceId,
    ...(query.role ? { role: query.role } : {}),
    ...(escaped ? { user: { OR: [
      { name: { contains: escaped, mode: "insensitive" as const } },
      ...(canSeeEmails ? [{ email: { contains: escaped, mode: "insensitive" as const } }] : []),
    ] } } : {}),
  };
  const [rows, total] = await Promise.all([
    db.workspaceMember.findMany({
      where,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      take: PAGE_SIZE,
      orderBy: [{ role: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } },
    }),
    db.workspaceMember.count({ where }),
  ]);
  return {
    members: rows.map((member) => asMemberRow(member, canSeeEmails)),
    nextCursor: rows.length === PAGE_SIZE ? rows.at(-1)?.id ?? null : null,
    total,
  };
}

export async function listWorkspaceInvitations(
  actorUserId: string,
  workspaceId: string,
  status: "ALL" | "PENDING" | "EXPIRED" | "REVOKED",
  query: InvitationDirectoryQuery = {},
  db: PrismaExecutor = prisma,
) {
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "VIEW_SETTINGS");
  const now = new Date();
  const invitations = await db.workspaceInvitation.findMany({
    where: {
      workspaceId,
      status: { in: ["PENDING", "EXPIRED", "REVOKED"] },
      ...(status === "PENDING" ? { status: "PENDING", expiresAt: { gt: now } } : {}),
      ...(status === "EXPIRED" ? { OR: [{ status: "EXPIRED" }, { status: "PENDING", expiresAt: { lte: now } }] } : {}),
      ...(status === "REVOKED" ? { status: "REVOKED" } : {}),
    },
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE,
    select: { id: true, emailNormalized: true, role: true, status: true, createdAt: true, expiresAt: true },
  });
  const pendingCount = await db.workspaceInvitation.count({ where: { workspaceId, status: "PENDING", expiresAt: { gt: now } } });
  const total = await db.workspaceInvitation.count({
    where: {
      workspaceId,
      status: { in: ["PENDING", "EXPIRED", "REVOKED"] },
      ...(status === "PENDING" ? { status: "PENDING", expiresAt: { gt: now } } : {}),
      ...(status === "EXPIRED" ? { OR: [{ status: "EXPIRED" }, { status: "PENDING", expiresAt: { lte: now } }] } : {}),
      ...(status === "REVOKED" ? { status: "REVOKED" } : {}),
    },
  });
  return {
    invitations: invitations.map((invitation) => ({
      id: invitation.id,
      email: actor.role === "MEMBER" ? null : invitation.emailNormalized,
      role: invitation.role as Exclude<WorkspaceRole, "OWNER">,
      status: invitation.status === "PENDING" && invitation.expiresAt <= now ? "EXPIRED" as const : invitation.status,
      createdAt: invitation.createdAt.toISOString(),
      expiresAt: invitation.expiresAt.toISOString(),
    })),
    pendingCount,
    total,
    nextCursor: invitations.length === PAGE_SIZE ? invitations.at(-1)?.id ?? null : null,
  };
}

async function lockInviteRateLimit(tx: PrismaExecutor, workspaceId: string, hashedEmail: string) {
  // pg_advisory_xact_lock returns PostgreSQL's `void` type, which Prisma cannot
  // deserialize as a query result. The IS NULL expression preserves the lock
  // side effect while returning a supported boolean column.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace-invites:${workspaceId}`}, 0)) IS NULL`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`invitation-email:${hashedEmail}`}, 0)) IS NULL`;
}

async function recordInvitationAction(
  tx: PrismaExecutor,
  input: { id: string; workspaceId: string; invitationId: string; emailHash: string },
  now: Date,
) {
  await lockInviteRateLimit(tx, input.workspaceId, input.emailHash);
  const start = utcDayStart(now);
  const [workspaceCount, emailCount] = await Promise.all([
    tx.workspaceInvitationAction.count({ where: { workspaceId: input.workspaceId, createdAt: { gte: start } } }),
    tx.workspaceInvitationAction.count({ where: { emailHash: input.emailHash, createdAt: { gte: start } } }),
  ]);
  if (workspaceCount >= 50 || emailCount >= 3) {
    throw new ServiceError("RATE_LIMITED", 429, "Invitation limit reached. Try again tomorrow.");
  }
  await tx.workspaceInvitationAction.create({ data: { ...input, createdAt: now } });
}

function invitationUrl(token: string): string {
  const env = getServerEnv();
  return new URL(`/invite/${encodeURIComponent(token)}`, env.betterAuthUrl).toString();
}

async function deliverInvitation(
  invitation: { id: string; workspaceId: string; emailNormalized: string; tokenHash: string },
  token: string,
  workspaceName: string,
  actionId: string,
  db: PrismaExecutor,
): Promise<{ delivery: "sent" | "not_configured" | "failed"; inviteLink: string | null }> {
  const sender = createInvitationEmailSender();
  const link = invitationUrl(token);
  try {
    await sender.send({ to: invitation.emailNormalized, workspaceName, invitationUrl: link, idempotencyKey: `workspace-invitation/${actionId}` });
    if (sender.configured) {
      await db.$transaction(async (tx) => {
        await lockWorkspaceForMutation(tx, invitation.workspaceId);
        await tx.$queryRaw`SELECT "id" FROM "WorkspaceInvitation" WHERE "id" = ${invitation.id} FOR UPDATE`;
        await tx.workspaceInvitation.updateMany({
          where: { id: invitation.id, workspaceId: invitation.workspaceId, tokenHash: invitation.tokenHash, status: "PENDING" },
          data: { emailDeliveredAt: new Date() },
        });
      });
      return { delivery: "sent", inviteLink: null };
    }
    return { delivery: "not_configured", inviteLink: link };
  } catch {
    return { delivery: "failed", inviteLink: link };
  }
}

function canIssueInvitationRole(actorRole: WorkspaceRole, invitationRole: WorkspaceRole): boolean {
  return invitationRole === "MEMBER"
    ? actorRole === "OWNER" || actorRole === "ADMIN"
    : invitationRole === "ADMIN" && actorRole === "OWNER";
}

async function lockInvitationForMutation(tx: PrismaExecutor, workspaceId: string, invitationId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "WorkspaceInvitation" WHERE "id" = ${invitationId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
}

async function revokePendingInvitationsForUser(
  tx: PrismaExecutor,
  workspaceId: string,
  userId: string,
  newRole: WorkspaceRole | null = null,
  now = new Date(),
): Promise<number> {
  const disallowedRoles = newRole === "OWNER"
    ? []
    : newRole === "ADMIN"
      ? (["ADMIN"] as const)
      : null;
  if (disallowedRoles && disallowedRoles.length === 0) return 0;
  const updated = await tx.workspaceInvitation.updateMany({
    where: {
      workspaceId,
      invitedById: userId,
      status: "PENDING",
      ...(disallowedRoles ? { role: { in: [...disallowedRoles] } } : {}),
    },
    data: { status: "REVOKED", revokedAt: now },
  });
  return updated.count;
}

/** Revoke invitations issued by an account before Better Auth deletes the user. */
export async function revokePendingInvitationsIssuedByUser(userId: string, db: PrismaExecutor = prisma): Promise<void> {
  const invitations = await db.workspaceInvitation.findMany({
    where: { invitedById: userId, status: "PENDING" },
    select: { workspaceId: true },
  });
  for (const { workspaceId } of invitations) {
    await db.$transaction(async (tx) => {
      await lockWorkspaceForMutation(tx, workspaceId);
      await tx.workspaceInvitation.updateMany({
        where: { workspaceId, invitedById: userId, status: "PENDING" },
        data: { status: "REVOKED", revokedAt: new Date() },
      });
    });
  }
}

export async function createWorkspaceInvitation(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
) {
  const input = createInvitationSchema.parse(rawInput);
  const email = normalizedEmail(input.email);
  const role = input.role;
  const token = generateWorkspaceInvitationToken();
  const tokenDigest = hashWorkspaceInvitationToken(token);
  const now = new Date();
  const id = randomUUID();
  const actionId = randomUUID();
  const { invitation, workspaceName, actorRole } = await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const currentActor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_INVITATIONS");
    if (!canIssueInvitationRole(currentActor.role, role)) {
      throw new ServiceError("FORBIDDEN", 403, "Only an owner can invite an Admin.");
    }
    const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
    if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
    const existingMember = await tx.workspaceMember.findFirst({
      where: { workspaceId, user: { email: { equals: email, mode: "insensitive" } } },
      select: { id: true },
    });
    if (existingMember) throw new ServiceError("CONFLICT", 409, "This email is already a workspace member.");
    await lockInviteRateLimit(tx, workspaceId, emailHash(email));
    await tx.workspaceInvitation.updateMany({
      where: { workspaceId, emailNormalized: email, status: "PENDING", expiresAt: { lte: now } },
      data: { status: "EXPIRED" },
    });
    if (await tx.workspaceInvitation.findFirst({ where: { workspaceId, emailNormalized: email, status: "PENDING" }, select: { id: true } })) {
      throw new ServiceError("CONFLICT", 409, "An invitation is already pending for this email. Resend it instead.");
    }
    const created = await tx.workspaceInvitation.create({ data: {
      id, workspaceId, emailNormalized: email, role, tokenHash: tokenDigest,
      status: "PENDING", expiresAt: new Date(now.getTime() + INVITATION_TTL_MS), invitedById: actorUserId, createdAt: now,
    } });
    await recordInvitationAction(tx, { id: actionId, workspaceId, invitationId: id, emailHash: emailHash(email) }, now);
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "INVITATION_CREATED", affectedCount: 1 } });
    return { invitation: created, workspaceName: workspace.name, actorRole: currentActor.role };
  }, {
    maxWait: 10_000,
    timeout: 15_000,
  });
  const delivery = await deliverInvitation(invitation, token, workspaceName, actionId, db);
  // The action row id is the durable idempotency key; it is not the invitation token.
  return {
    invitation: {
      id: invitation.id, email: actorRole === "MEMBER" ? null : invitation.emailNormalized,
      role: invitation.role as Exclude<WorkspaceRole, "OWNER">, status: "PENDING" as const,
      createdAt: invitation.createdAt.toISOString(), expiresAt: invitation.expiresAt.toISOString(),
    },
    ...delivery,
  };
}

export async function renewWorkspaceInvitation(
  actorUserId: string,
  workspaceId: string,
  invitationId: string,
  db: typeof prisma = prisma,
) {
  const token = generateWorkspaceInvitationToken();
  const tokenDigest = hashWorkspaceInvitationToken(token);
  const now = new Date();
  const actionId = randomUUID();
  const { renewed, workspaceName, actorRole } = await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const currentActor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_INVITATIONS");
    await lockInvitationForMutation(tx, workspaceId, invitationId);
    const existing = await tx.workspaceInvitation.findFirst({
      where: { id: invitationId, workspaceId },
      select: { id: true, emailNormalized: true, role: true, status: true },
    });
    const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
    if (!existing || !workspace) throw new ServiceError("NOT_FOUND", 404, "Invitation not found.");
    if (existing.status !== "PENDING") throw new ServiceError("CONFLICT", 409, "Only pending invitations can be resent.");
    if (!canIssueInvitationRole(currentActor.role, existing.role)) throw new ServiceError("FORBIDDEN", 403, "Only an owner can resend an Admin invitation.");
    await recordInvitationAction(tx, { id: actionId, workspaceId, invitationId, emailHash: emailHash(existing.emailNormalized) }, now);
    const result = await tx.workspaceInvitation.updateMany({
      where: { id: invitationId, workspaceId, status: "PENDING" },
      data: { tokenHash: tokenDigest, expiresAt: new Date(now.getTime() + INVITATION_TTL_MS), revokedAt: null, acceptedAt: null, emailDeliveredAt: null, createdAt: now },
    });
    if (!result.count) throw new ServiceError("CONFLICT", 409, "Only pending invitations can be resent.");
    const updated = await tx.workspaceInvitation.findUnique({ where: { id: invitationId } });
    if (!updated) throw new ServiceError("NOT_FOUND", 404, "Invitation not found.");
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "INVITATION_RESENT", affectedCount: 1 } });
    return { renewed: updated, workspaceName: workspace.name, actorRole: currentActor.role };
  });
  const delivery = await deliverInvitation(renewed, token, workspaceName, actionId, db);
  return {
    invitation: { id: renewed.id, email: actorRole === "MEMBER" ? null : renewed.emailNormalized, role: renewed.role as Exclude<WorkspaceRole, "OWNER">, status: "PENDING" as const, createdAt: renewed.createdAt.toISOString(), expiresAt: renewed.expiresAt.toISOString() },
    ...delivery,
  };
}

export async function revokeWorkspaceInvitation(actorUserId: string, workspaceId: string, invitationId: string, db: PrismaExecutor = prisma) {
  await db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_INVITATIONS");
    await lockInvitationForMutation(tx, workspaceId, invitationId);
    const invitation = await tx.workspaceInvitation.findFirst({ where: { id: invitationId, workspaceId }, select: { id: true, role: true, status: true } });
    if (!invitation) throw new ServiceError("NOT_FOUND", 404, "Invitation not found.");
    if (!canIssueInvitationRole(actor.role, invitation.role)) throw new ServiceError("FORBIDDEN", 403, "Only an owner can revoke an Admin invitation.");
    if (invitation.status !== "PENDING") throw new ServiceError("CONFLICT", 409, "Only pending invitations can be revoked.");
    const result = await tx.workspaceInvitation.updateMany({
      where: { id: invitationId, workspaceId, status: "PENDING" },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    if (!result.count) throw new ServiceError("CONFLICT", 409, "Only pending invitations can be revoked.");
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "INVITATION_REVOKED", affectedCount: 1 } });
  });
  return { revoked: true };
}

const INVITATION_UNAVAILABLE = "This invitation is no longer available";

async function acceptWorkspaceInvitationRecord(
  actorUserId: string,
  invitationId: string,
  expectedTokenHash: string | null,
  db: typeof prisma,
) {
  const target = await db.workspaceInvitation.findUnique({ where: { id: invitationId }, select: { workspaceId: true } });
  if (!target) throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
  const now = new Date();

  return db.$transaction(async (tx) => {
    // Every invitation transition takes locks in Workspace -> Invitation order.
    await lockWorkspaceForMutation(tx, target.workspaceId);
    await lockInvitationForMutation(tx, target.workspaceId, invitationId);
    const invitation = await tx.workspaceInvitation.findUnique({
      where: { id: invitationId },
      include: { workspace: { select: { id: true, slug: true, defaultLandingPage: true } } },
    });
    if (!invitation || invitation.workspaceId !== target.workspaceId || (expectedTokenHash && invitation.tokenHash !== expectedTokenHash)) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }

    const member = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: actorUserId } },
      select: { id: true },
    });
    // The signed-in accept-by-id action is idempotent for an existing member.
    // A bearer link is single-use and must not keep succeeding after consume.
    if (invitation.status === "ACCEPTED" && member && expectedTokenHash === null) {
      return { workspaceId: invitation.workspaceId, workspaceSlug: invitation.workspace.slug, landingPage: invitation.workspace.defaultLandingPage };
    }
    if (invitation.status !== "PENDING" || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= now) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }

    const user = await tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, email: true, emailVerified: true } });
    if (!user || normalizedEmail(user.email) !== invitation.emailNormalized) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }
    if (!user.emailVerified) {
      throw new ServiceError("FORBIDDEN", 403, "Verify your email address before accepting this invitation.");
    }
    const inviter = invitation.invitedById
      ? await tx.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: invitation.invitedById } },
          select: { role: true },
        })
      : null;
    if (!inviter || !canIssueInvitationRole(inviter.role, invitation.role)) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }

    // The compound upsert makes duplicate invites and repeated submissions idempotent.
    await tx.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: actorUserId } },
      create: { id: randomUUID(), workspaceId: invitation.workspaceId, userId: actorUserId, role: invitation.role, lastActiveAt: now },
      update: { lastActiveAt: now },
    });
    await tx.workspaceInvitation.update({ where: { id: invitation.id }, data: { status: "ACCEPTED", acceptedAt: now } });
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId: invitation.workspaceId, actorUserId, action: "INVITATION_ACCEPTED", affectedCount: 1 } });
    return { workspaceId: invitation.workspaceId, workspaceSlug: invitation.workspace.slug, landingPage: invitation.workspace.defaultLandingPage };
  });
}

export async function acceptWorkspaceInvitation(actorUserId: string, token: string, db: typeof prisma = prisma) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
  }
  const tokenHash = hashWorkspaceInvitationToken(token);
  const invitation = await db.workspaceInvitation.findUnique({ where: { tokenHash }, select: { id: true, workspaceId: true } });
  if (!invitation) throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
  return acceptWorkspaceInvitationRecord(actorUserId, invitation.id, tokenHash, db);
}

export async function acceptWorkspaceInvitationById(actorUserId: string, invitationId: string, db: typeof prisma = prisma) {
  if (typeof invitationId !== "string" || invitationId.length < 1 || invitationId.length > 128) {
    throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
  }
  return acceptWorkspaceInvitationRecord(actorUserId, invitationId, null, db);
}

export async function updateMemberRoleForSettings(actorUserId: string, workspaceId: string, memberId: string, role: WorkspaceRole, db: typeof prisma = prisma) {
  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_MEMBER_ROLES");
    const target = await tx.workspaceMember.findFirst({ where: { id: memberId, workspaceId }, include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } } });
    if (!target) throw new ServiceError("NOT_FOUND", 404, "Workspace member not found.");
    if (target.userId === actorUserId) throw new ServiceError("FORBIDDEN", 403, "You cannot change your own workspace role.");
    if (actor.role !== "OWNER" && (target.role === "OWNER" || role === "OWNER")) throw new ServiceError("FORBIDDEN", 403, "Only an owner can assign or change an owner role.");
    if (target.role === role) return { ...target, user: { ...target.user, email: actor.role === "MEMBER" ? null : target.user.email } };
    if (target.role === "OWNER" && role !== "OWNER" && await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } }) <= 1) throw new ServiceError("CONFLICT", 409, "Cannot demote the last workspace owner.");
    const updated = await tx.workspaceMember.update({ where: { id: memberId }, data: { role }, include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } } });
    const roleRank: Record<WorkspaceRole, number> = { MEMBER: 1, ADMIN: 2, OWNER: 3 };
    if (roleRank[role] < roleRank[target.role]) {
      await revokePendingInvitationsForUser(tx, workspaceId, target.userId, role);
    }
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "MEMBER_ROLE_CHANGED", affectedCount: 1 } });
    return { ...updated, user: { ...updated.user, email: actor.role === "MEMBER" ? null : updated.user.email } };
  });
}

export async function removeMemberForSettings(actorUserId: string, workspaceId: string, memberId: string, db: typeof prisma = prisma) {
  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "VIEW_SETTINGS");
    const target = memberId === "me"
      ? await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorUserId } }, select: { id: true, userId: true, role: true } })
      : await tx.workspaceMember.findFirst({ where: { id: memberId, workspaceId }, select: { id: true, userId: true, role: true } });
    if (!target) throw new ServiceError("NOT_FOUND", 404, "Workspace member not found.");
    const isLeaving = target.userId === actorUserId;
    if (!isLeaving && !can(actor.role, "REMOVE_MEMBERS")) throw new ServiceError("FORBIDDEN", 403, "You do not have permission to remove workspace members.");
    if (isLeaving && actor.role === "OWNER") throw new ServiceError("CONFLICT", 409, "Transfer ownership before leaving this workspace.");
    if (actor.role === "ADMIN" && target.role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can remove members only.");
    if (target.role === "OWNER" && await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } }) <= 1) throw new ServiceError("CONFLICT", 409, "Cannot remove the last workspace owner.");
    await tx.investigation.updateMany({ where: { workspaceId, createdById: target.userId, creatorMembershipRemovedAt: null }, data: { creatorMembershipRemovedAt: new Date() } });
    await revokePendingInvitationsForUser(tx, workspaceId, target.userId);
    await tx.workspaceMember.delete({ where: { id: target.id } });
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: isLeaving ? "MEMBER_LEFT" : "MEMBER_REMOVED", affectedCount: 1 } });
    return { removedMemberId: memberId, left: isLeaving };
  });
}

export async function transferOwnershipForSettings(
  actorUserId: string,
  workspaceId: string,
  rawInput: unknown,
  db: typeof prisma = prisma,
): Promise<{ previousOwnerId: string; newOwnerId: string }> {
  const input = transferOwnershipSchema.parse(rawInput);

  return db.$transaction(async (tx) => {
    await lockWorkspaceForMutation(tx, workspaceId);
    const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "TRANSFER_OWNERSHIP");
    const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
    if (!workspace || workspace.slug !== input.confirmationSlug) {
      throw new ServiceError("BAD_REQUEST", 400, "Type the workspace slug exactly to confirm ownership transfer.");
    }

    const target = await tx.workspaceMember.findFirst({
      where: { id: input.targetMemberId, workspaceId },
      select: { id: true, role: true },
    });
    if (!target) throw new ServiceError("NOT_FOUND", 404, "Target member not found.");
    if (target.id === actor.id) {
      throw new ServiceError("BAD_REQUEST", 400, "Select another member to transfer ownership.");
    }
    if (target.role === "OWNER") {
      throw new ServiceError("BAD_REQUEST", 400, "Select an active Admin or Member as the new owner.");
    }

    await tx.workspaceMember.updateMany({
      where: { workspaceId, role: "OWNER" },
      data: { role: "ADMIN" },
    });
    await tx.workspaceMember.update({ where: { id: target.id }, data: { role: "OWNER" } });
    await revokePendingInvitationsForUser(tx, workspaceId, actorUserId, "ADMIN");
    await tx.workspaceAuditLog.create({
      data: {
        id: randomUUID(),
        workspaceId,
        actorUserId,
        action: "OWNERSHIP_TRANSFERRED",
        affectedCount: 1,
      },
    });
    return { previousOwnerId: actor.id, newOwnerId: target.id };
  });
}

