import "server-only";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { WorkspaceRole } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { ServiceError } from "@/lib/services/errors";
import { createInvitationEmailSender } from "@/lib/services/invitation-email-service";
import { requireSettingsWorkspaceMembership } from "@/lib/services/workspace-settings-service";
import type { PrismaExecutor } from "@/lib/services/workspace-service";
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
    where: { workspaceId, status: { in: ["PENDING", "EXPIRED", "REVOKED"] } }, orderBy: { createdAt: "desc" }, take: PAGE_SIZE,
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
    orderBy: { createdAt: "desc" }, take: PAGE_SIZE,
    select: { id: true, emailNormalized: true, role: true, status: true, createdAt: true, expiresAt: true },
  });
  const pendingCount = await db.workspaceInvitation.count({ where: { workspaceId, status: "PENDING", expiresAt: { gt: now } } });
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
      await db.workspaceInvitation.updateMany({
        where: { id: invitation.id, workspaceId: invitation.workspaceId, tokenHash: invitation.tokenHash, status: "PENDING" },
        data: { emailDeliveredAt: new Date() },
      });
      return { delivery: "sent", inviteLink: null };
    }
    return { delivery: "not_configured", inviteLink: link };
  } catch {
    return { delivery: "failed", inviteLink: link };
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
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "MANAGE_INVITATIONS");
  if (actor.role === "ADMIN" && role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can invite members only.");
  const [workspace, existingMember, pending] = await Promise.all([
    db.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true } }),
    db.workspaceMember.findFirst({ where: { workspaceId, user: { email: { equals: email, mode: "insensitive" } } }, select: { id: true } }),
    db.workspaceInvitation.findFirst({ where: { workspaceId, emailNormalized: email, status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true } }),
  ]);
  if (!workspace) throw new ServiceError("NOT_FOUND", 404, "Workspace not found.");
  if (existingMember) throw new ServiceError("CONFLICT", 409, "This email is already a workspace member.");
  if (pending) throw new ServiceError("CONFLICT", 409, "An invitation is already pending for this email. Resend it instead.");
  const token = generateWorkspaceInvitationToken();
  const tokenDigest = hashWorkspaceInvitationToken(token);
  const now = new Date();
  const id = randomUUID();
  const actionId = randomUUID();
  const invitation = await db.$transaction(async (tx) => {
    const currentActor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_INVITATIONS");
    if (currentActor.role === "ADMIN" && role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can invite members only.");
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
    return created;
  });
  const delivery = await deliverInvitation(invitation, token, workspace.name, actionId, db);
  // The action row id is the durable idempotency key; it is not the invitation token.
  return {
    invitation: {
      id: invitation.id, email: actor.role === "MEMBER" ? null : invitation.emailNormalized,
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
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "MANAGE_INVITATIONS");
  const [existing, workspace] = await Promise.all([
    db.workspaceInvitation.findFirst({ where: { id: invitationId, workspaceId }, select: { id: true, emailNormalized: true, role: true, status: true } }),
    db.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } }),
  ]);
  if (!existing || !workspace) throw new ServiceError("NOT_FOUND", 404, "Invitation not found.");
  if (existing.status === "REVOKED" || existing.status === "ACCEPTED") throw new ServiceError("CONFLICT", 409, "This invitation can no longer be resent.");
  const token = generateWorkspaceInvitationToken();
  const tokenDigest = hashWorkspaceInvitationToken(token);
  const now = new Date();
  const actionId = randomUUID();
  const renewed = await db.$transaction(async (tx) => {
    const currentActor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_INVITATIONS");
    if (currentActor.role === "ADMIN" && existing.role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can resend member invitations only.");
    await recordInvitationAction(tx, { id: actionId, workspaceId, invitationId, emailHash: emailHash(existing.emailNormalized) }, now);
    const updated = await tx.workspaceInvitation.update({
      where: { id: invitationId },
      data: { tokenHash: tokenDigest, status: "PENDING", expiresAt: new Date(now.getTime() + INVITATION_TTL_MS), revokedAt: null, acceptedAt: null, emailDeliveredAt: null, createdAt: now },
    });
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "INVITATION_RESENT", affectedCount: 1 } });
    return updated;
  });
  const delivery = await deliverInvitation(renewed, token, workspace.name, actionId, db);
  return {
    invitation: { id: renewed.id, email: actor.role === "MEMBER" ? null : renewed.emailNormalized, role: renewed.role as Exclude<WorkspaceRole, "OWNER">, status: "PENDING" as const, createdAt: renewed.createdAt.toISOString(), expiresAt: renewed.expiresAt.toISOString() },
    ...delivery,
  };
}

export async function revokeWorkspaceInvitation(actorUserId: string, workspaceId: string, invitationId: string, db: PrismaExecutor = prisma) {
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "MANAGE_INVITATIONS");
  const invitation = await db.workspaceInvitation.findFirst({ where: { id: invitationId, workspaceId }, select: { id: true, role: true, status: true } });
  if (!invitation) throw new ServiceError("NOT_FOUND", 404, "Invitation not found.");
  if (actor.role === "ADMIN" && invitation.role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can revoke member invitations only.");
  if (invitation.status !== "PENDING") throw new ServiceError("CONFLICT", 409, "Only pending invitations can be revoked.");
  await db.$transaction(async (tx) => {
    await requireSettingsWorkspaceMembership(actorUserId, workspaceId, tx, "MANAGE_INVITATIONS");
    await tx.workspaceInvitation.update({ where: { id: invitationId }, data: { status: "REVOKED", revokedAt: new Date() } });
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
  const user = await db.user.findUnique({ where: { id: actorUserId }, select: { id: true, email: true, emailVerified: true } });
  if (!user) throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
  const now = new Date();

  return db.$transaction(async (tx) => {
    // Serialize accepts for a single invitation, including simultaneous requests from two tabs.
    await tx.$queryRaw`SELECT "id" FROM "WorkspaceInvitation" WHERE "id" = ${invitationId} FOR UPDATE`;
    const invitation = await tx.workspaceInvitation.findUnique({
      where: { id: invitationId },
      include: { workspace: { select: { id: true, slug: true, defaultLandingPage: true } } },
    });
    if (!invitation || (expectedTokenHash && invitation.tokenHash !== expectedTokenHash)) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }
    const emailMatches = normalizedEmail(user.email) === invitation.emailNormalized;
    if (!emailMatches || (!user.emailVerified && !invitation.emailDeliveredAt)) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }

    const member = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: actorUserId } },
      select: { id: true },
    });
    if (invitation.status === "ACCEPTED" && member) {
      return { workspaceId: invitation.workspaceId, workspaceSlug: invitation.workspace.slug, landingPage: invitation.workspace.defaultLandingPage };
    }
    if (invitation.status !== "PENDING" || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= now) {
      throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
    }

    // The compound upsert makes duplicate invites and repeated submissions idempotent.
    await tx.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: actorUserId } },
      create: { id: randomUUID(), workspaceId: invitation.workspaceId, userId: actorUserId, role: invitation.role, lastActiveAt: now },
      update: { lastActiveAt: now },
    });
    await tx.workspaceInvitation.update({ where: { id: invitation.id }, data: { status: "ACCEPTED", acceptedAt: now } });
    // Delivery through the configured sender proves mailbox control. Copy-link invites do not.
    if (invitation.emailDeliveredAt && !user.emailVerified) {
      await tx.user.update({ where: { id: actorUserId }, data: { emailVerified: true } });
    }
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId: invitation.workspaceId, actorUserId, action: "INVITATION_ACCEPTED", affectedCount: 1 } });
    return { workspaceId: invitation.workspaceId, workspaceSlug: invitation.workspace.slug, landingPage: invitation.workspace.defaultLandingPage };
  });
}

export async function acceptWorkspaceInvitation(actorUserId: string, token: string, db: typeof prisma = prisma) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    throw new ServiceError("NOT_FOUND", 404, INVITATION_UNAVAILABLE);
  }
  const tokenHash = hashWorkspaceInvitationToken(token);
  const invitation = await db.workspaceInvitation.findUnique({ where: { tokenHash }, select: { id: true } });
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
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "MANAGE_MEMBER_ROLES");
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
    const target = await tx.workspaceMember.findFirst({ where: { id: memberId, workspaceId }, include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } } });
    if (!target) throw new ServiceError("NOT_FOUND", 404, "Workspace member not found.");
    if (target.userId === actorUserId) throw new ServiceError("FORBIDDEN", 403, "You cannot change your own workspace role.");
    if (actor.role === "ADMIN" && target.role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can change roles for members only.");
    if (actor.role !== "OWNER" && (target.role === "OWNER" || role === "OWNER")) throw new ServiceError("FORBIDDEN", 403, "Only an owner can assign or change an owner role.");
    if (target.role === role) return { ...target, user: { ...target.user, email: actor.role === "MEMBER" ? null : target.user.email } };
    if (target.role === "OWNER" && role !== "OWNER" && await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } }) <= 1) throw new ServiceError("CONFLICT", 409, "Cannot demote the last workspace owner.");
    const updated = await tx.workspaceMember.update({ where: { id: memberId }, data: { role }, include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } } });
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "MEMBER_ROLE_CHANGED", affectedCount: 1 } });
    return { ...updated, user: { ...updated.user, email: actor.role === "MEMBER" ? null : updated.user.email } };
  });
}

export async function removeMemberForSettings(actorUserId: string, workspaceId: string, memberId: string, db: typeof prisma = prisma) {
  const actor = await requireSettingsWorkspaceMembership(actorUserId, workspaceId, db, "REMOVE_MEMBERS");
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
    const target = await tx.workspaceMember.findFirst({ where: { id: memberId, workspaceId }, select: { id: true, userId: true, role: true } });
    if (!target) throw new ServiceError("NOT_FOUND", 404, "Workspace member not found.");
    if (target.userId === actorUserId) throw new ServiceError("FORBIDDEN", 403, "You cannot remove yourself from this workspace.");
    if (actor.role === "ADMIN" && target.role !== "MEMBER") throw new ServiceError("FORBIDDEN", 403, "Admins can remove members only.");
    if (target.role === "OWNER" && await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } }) <= 1) throw new ServiceError("CONFLICT", 409, "Cannot remove the last workspace owner.");
    await tx.investigation.updateMany({ where: { workspaceId, createdById: target.userId, creatorMembershipRemovedAt: null }, data: { creatorMembershipRemovedAt: new Date() } });
    await tx.workspaceMember.delete({ where: { id: memberId } });
    await tx.workspaceAuditLog.create({ data: { id: randomUUID(), workspaceId, actorUserId, action: "MEMBER_REMOVED", affectedCount: 1 } });
    return { removedMemberId: memberId };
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
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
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

