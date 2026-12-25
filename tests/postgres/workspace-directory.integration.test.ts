import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { prisma } from "../../src/lib/prisma";
import { ServiceError } from "../../src/lib/services/errors";
import {
  checkDirectoryWorkspaceSlug,
  createWorkspaceFromDirectory,
  getWorkspaceDirectoryForUser,
  openWorkspaceForUser,
  WorkspaceSlugTakenError,
} from "../../src/lib/services/workspace-directory-service";
import {
  acceptWorkspaceInvitationById,
  acceptWorkspaceInvitation,
  hashWorkspaceInvitationToken,
  renewWorkspaceInvitation,
  revokeWorkspaceInvitation,
  updateMemberRoleForSettings,
  transferOwnershipForSettings,
  removeMemberForSettings,
  createWorkspaceInvitation,
  listWorkspaceInvitations,
} from "../../src/lib/services/workspace-members-service";
import { clearRepositoryAccessCache } from "../../src/lib/services/repository-access-service";
import { getRepositoryForWorkspace } from "../../src/lib/services/repository-service";
import { listRepositoryRevisions } from "../../src/lib/services/indexing-service";
import { getInvestigationForWorkspace } from "../../src/lib/services/investigation-service";
import { getRepositoryEvolutionRevisionDetail } from "../../src/lib/services/repository-evolution-service";

function isInvitationAcceptance(value: unknown): value is { workspaceId: string } {
  return typeof value === "object" && value !== null && "workspaceId" in value && typeof value.workspaceId === "string";
}

describe("workspace directory PostgreSQL integration", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const actorId = `wd_actor_${suffix}`;
  const otherId = `wd_other_${suffix}`;
  const unverifiedId = `wd_unverified_${suffix}`;
  const listOwnerId = `wd_list_owner_${suffix}`;
  const workspaceIds = new Set<string>();
  const repositoryIds = new Set<string>();
  const revisionIds = new Set<string>();
  const investigationIds = new Set<string>();
  const additionalUserIds = new Set<string>();

  before(async () => {
    process.env.BETTER_AUTH_URL ||= "http://127.0.0.1:3102";
    if (!process.env.BETTER_AUTH_SECRET || process.env.BETTER_AUTH_SECRET.length < 32) {
      process.env.BETTER_AUTH_SECRET = "test-secret-at-least-32-characters-long-1234";
    }
    await prisma.$queryRaw`SELECT 1`;
    await prisma.user.createMany({ data: [
      { id: actorId, email: `wd-actor-${suffix}@example.test`, name: "Directory Actor", emailVerified: true },
      { id: otherId, email: `wd-other-${suffix}@example.test`, name: "Other Person", emailVerified: true },
      { id: unverifiedId, email: `wd-unverified-${suffix}@example.test`, name: "Unverified Person", emailVerified: false },
      { id: listOwnerId, email: `wd-list-owner-${suffix}@example.test`, name: "List Owner", emailVerified: true },
    ] });
  });

  after(async () => {
    clearRepositoryAccessCache(actorId);
    try {
      if (investigationIds.size) await prisma.investigation.deleteMany({ where: { id: { in: [...investigationIds] } } });
      if (revisionIds.size) await prisma.repositoryRevision.deleteMany({ where: { id: { in: [...revisionIds] } } });
      if (repositoryIds.size) await prisma.repository.deleteMany({ where: { id: { in: [...repositoryIds] } } });
      if (workspaceIds.size) await prisma.workspace.deleteMany({ where: { id: { in: [...workspaceIds] } } });
      await prisma.user.deleteMany({ where: { id: { in: [actorId, otherId, unverifiedId, listOwnerId] } } });
      if (additionalUserIds.size) await prisma.user.deleteMany({ where: { id: { in: [...additionalUserIds] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function makeWorkspace(ownerId: string, slug: string, name = slug) {
    const workspace = await prisma.workspace.create({
      data: {
        id: `wd_ws_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
        name,
        slug,
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    });
    workspaceIds.add(workspace.id);
    return workspace;
  }

  async function makeInvitation(workspaceId: string, email: string, options: { status?: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED"; expiresAt?: Date; delivered?: boolean; role?: "ADMIN" | "MEMBER"; invitedById?: string; token?: string } = {}) {
    const id = `wd_inv_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    await prisma.workspaceInvitation.create({
      data: {
        id,
        workspaceId,
        emailNormalized: email.toLowerCase(),
        role: options.role ?? "MEMBER",
        tokenHash: options.token ? hashWorkspaceInvitationToken(options.token) : randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""),
        status: options.status ?? "PENDING",
        expiresAt: options.expiresAt ?? new Date(Date.now() + 86_400_000),
        emailDeliveredAt: options.delivered ? new Date() : null,
        invitedById: options.invitedById ?? listOwnerId,
        revokedAt: options.status === "REVOKED" ? new Date() : null,
        acceptedAt: options.status === "ACCEPTED" ? new Date() : null,
      },
    });
    return id;
  }

  async function awaitWorkspaceLockWaiters(pool: Pool, minimumWaiters: number) {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FROM "Workspace"%FOR UPDATE%'`);
      if (Number(result.rows[0]?.count) >= minimumWaiters) return true;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return false;
  }

  it("creates a workspace atomically with owner, activity and audit; redirects to GitHub settings", async () => {
    const result = await createWorkspaceFromDirectory(actorId, { name: "Directory   Workspace", slug: `wd-create-${suffix}` });
    const created = result.workspace;
    workspaceIds.add(created.id);
    const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: created.id, userId: actorId } } });
    const audit = await prisma.workspaceAuditLog.findFirst({ where: { workspaceId: created.id, actorUserId: actorId, action: "WORKSPACE_CREATED" } });
    assert.equal(created.name, "Directory Workspace");
    assert.equal(membership?.role, "OWNER");
    assert.ok(membership?.lastActiveAt);
    assert.ok(audit);
    const connection = await prisma.account.findFirst({ where: { userId: actorId, providerId: "github" } });
    assert.equal(connection, null);
  });

  it("handles duplicate slug and parallel unique slug races with a safe suggestion", async () => {
    const slug = `wd-unique-${suffix}`;
    await makeWorkspace(actorId, slug);
    await assert.rejects(createWorkspaceFromDirectory(otherId, { name: "Second", slug }), (error: unknown) => {
      assert.ok(error instanceof WorkspaceSlugTakenError);
      assert.equal(error.suggestion, `${slug}-2`);
      return true;
    });
    const raceSlug = `wd-race-${suffix}`;
    const results = await Promise.allSettled([
      createWorkspaceFromDirectory(actorId, { name: "Race One", slug: raceSlug }),
      createWorkspaceFromDirectory(otherId, { name: "Race Two", slug: raceSlug }),
    ]);
    const succeeded = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(succeeded.length, 1);
    assert.equal(rejected.length, 1);
    const winning = (succeeded[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createWorkspaceFromDirectory>>>).value;
    workspaceIds.add(winning.workspace.id);
    assert.ok((rejected[0] as PromiseRejectedResult).reason instanceof WorkspaceSlugTakenError);
  });

  it("enforces owned-workspace and per-hour creation limits transactionally", async () => {
    const limitOwnerId = `wd_limit_${suffix}`;
    await prisma.user.create({ data: { id: limitOwnerId, email: `${limitOwnerId}@example.test`, name: "Limit Owner", emailVerified: true } });
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const workspaceId = `wd_limit_ws_${suffix}_${index}`;
      await prisma.workspace.create({ data: { id: workspaceId, name: `Limit ${index}`, slug: `wd-limit-${suffix}-${index}`, members: { create: { id: `wd_limit_mem_${suffix}_${index}`, userId: limitOwnerId, role: "OWNER" } } } });
      ids.push(workspaceId);
      workspaceIds.add(workspaceId);
    }
    await assert.rejects(createWorkspaceFromDirectory(limitOwnerId, { name: "Eleventh", slug: `wd-eleventh-${suffix}` }), (error: unknown) => error instanceof ServiceError && error.statusCode === 429 && error.message.includes("10 workspaces"));
    await prisma.workspace.deleteMany({ where: { id: { in: ids } } });
    for (const id of ids) workspaceIds.delete(id);
    const rateUserId = `wd_rate_${suffix}`;
    await prisma.user.create({ data: { id: rateUserId, email: `${rateUserId}@example.test`, name: "Rate Owner", emailVerified: true } });
    const rateWorkspaceIds: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const created = await createWorkspaceFromDirectory(rateUserId, { name: `Rate ${index}`, slug: `wd-rate-${suffix}-${index}` });
      rateWorkspaceIds.push(created.workspace.id);
      workspaceIds.add(created.workspace.id);
    }
    await assert.rejects(createWorkspaceFromDirectory(rateUserId, { name: "Sixth", slug: `wd-rate-sixth-${suffix}` }), (error: unknown) => error instanceof ServiceError && error.statusCode === 429 && error.message.includes("5 workspaces"));
    await prisma.workspace.deleteMany({ where: { id: { in: rateWorkspaceIds } } });
    for (const id of rateWorkspaceIds) workspaceIds.delete(id);
    await prisma.user.deleteMany({ where: { id: { in: [limitOwnerId, rateUserId] } } });
  });

  it("accepts verified email invitations by id and is idempotent under concurrent submits", async () => {
    const workspace = await makeWorkspace(otherId, `wd-invite-${suffix}`);
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const invitationId = await makeInvitation(workspace.id, actor.email, { role: "ADMIN", invitedById: otherId });
    const results = await Promise.all([
      acceptWorkspaceInvitationById(actorId, invitationId),
      acceptWorkspaceInvitationById(actorId, invitationId),
    ]);
    assert.equal(results[0]?.workspaceId, workspace.id);
    assert.equal(results[1]?.workspaceId, workspace.id);
    const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: actorId } } });
    const auditCount = await prisma.workspaceAuditLog.count({ where: { workspaceId: workspace.id, actorUserId: actorId, action: "INVITATION_ACCEPTED" } });
    assert.equal(membership?.role, "ADMIN");
    assert.equal(auditCount, 1);
  });

  it("accepts an invitation for an existing member without adding a duplicate membership", async () => {
    const workspace = await makeWorkspace(actorId, `wd-existing-member-${suffix}`);
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const invitationId = await makeInvitation(workspace.id, actor.email, { invitedById: actorId });
    const accepted = await acceptWorkspaceInvitationById(actorId, invitationId);
    assert.equal(accepted.workspaceId, workspace.id);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: actorId } }), 1);
    assert.equal(await prisma.workspaceInvitation.count({ where: { id: invitationId, status: "ACCEPTED" } }), 1);
  });

  it("consumes bearer invitation tokens after the first successful acceptance", async () => {
    const workspace = await makeWorkspace(otherId, `wd-single-use-${suffix}`);
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const token = `single-use-${suffix}`.padEnd(40, "x");
    const invitationId = await makeInvitation(workspace.id, actor.email, { token, invitedById: otherId });

    const accepted = await acceptWorkspaceInvitation(actorId, token);
    assert.equal(accepted.workspaceId, workspace.id);
    await assert.rejects(acceptWorkspaceInvitation(actorId, token), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: actorId } }), 1);
    assert.equal(await prisma.workspaceInvitation.count({ where: { id: invitationId, status: "ACCEPTED" } }), 1);

    const membership = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: workspace.id, userId: actorId } },
      select: { id: true },
    });
    await removeMemberForSettings(otherId, workspace.id, membership.id);
    await assert.rejects(acceptWorkspaceInvitation(actorId, token), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: actorId } }), 0);
  });

  it("rejects expired, revoked, wrong-email and unverified invitations without changing email verification", async () => {
    const workspace = await makeWorkspace(otherId, `wd-invalid-invites-${suffix}`);
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const wrongEmailId = await makeInvitation(workspace.id, `different-${suffix}@example.test`);
    const unverifiedEmail = await prisma.user.findUniqueOrThrow({ where: { id: unverifiedId }, select: { email: true } });
    const unverifiedIdValue = await makeInvitation(workspace.id, unverifiedEmail.email);
    const expiredId = await makeInvitation(workspace.id, actor.email, { expiresAt: new Date(Date.now() - 1_000) });
    const revokedId = await makeInvitation(workspace.id, actor.email, { status: "REVOKED" });
    for (const invitationId of [wrongEmailId, expiredId, revokedId]) {
      await assert.rejects(acceptWorkspaceInvitationById(actorId, invitationId), (error: unknown) => error instanceof ServiceError && error.statusCode === 404 && error.message === "This invitation is no longer available");
    }
    await assert.rejects(acceptWorkspaceInvitationById(unverifiedId, unverifiedIdValue), (error: unknown) => error instanceof ServiceError && error.statusCode === 403);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: unverifiedId } }), 0);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: unverifiedId }, select: { emailVerified: true } })).emailVerified, false);
  });

  it("rejects a pending invitation after its inviter loses permission", async () => {
    const workspace = await makeWorkspace(listOwnerId, `wd-inviter-revoked-${suffix}`);
    await prisma.workspaceMember.create({ data: { id: `wd_inviter_admin_${suffix}`, workspaceId: workspace.id, userId: actorId, role: "ADMIN" } });
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: unverifiedId }, select: { email: true } });
    const invitationId = await makeInvitation(workspace.id, actor.email, { role: "ADMIN", invitedById: actorId });
    const inviterMembership = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: actorId } } });
    await updateMemberRoleForSettings(listOwnerId, workspace.id, inviterMembership.id, "MEMBER");
    await assert.rejects(acceptWorkspaceInvitationById(unverifiedId, invitationId), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: unverifiedId } }), 0);

    // Owner -> Admin transfer revokes only ADMIN invitations issued by the previous owner, keeping MEMBER invitations PENDING.
    const transferWorkspace = await makeWorkspace(listOwnerId, `wd-transfer-selective-revoke-${suffix}`);
    const successor = await prisma.workspaceMember.create({ data: { id: `wd_transfer_succ_${suffix}`, workspaceId: transferWorkspace.id, userId: actorId, role: "MEMBER" } });
    const adminInviteId = await makeInvitation(transferWorkspace.id, `admin-invite-${suffix}@example.test`, { role: "ADMIN", invitedById: listOwnerId });
    const memberInviteId = await makeInvitation(transferWorkspace.id, `member-invite-${suffix}@example.test`, { role: "MEMBER", invitedById: listOwnerId });
    await transferOwnershipForSettings(listOwnerId, transferWorkspace.id, { targetMemberId: successor.id, confirmationSlug: transferWorkspace.slug });
    assert.equal((await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: adminInviteId }, select: { status: true } })).status, "REVOKED");
    assert.equal((await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: memberInviteId }, select: { status: true } })).status, "PENDING");
  });

  it("serializes acceptance with revoke and resend; a replaced bearer token cannot be replayed", async () => {
    const workspace = await makeWorkspace(listOwnerId, `wd-invite-races-${suffix}`);
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const oldToken = `old-token-${suffix}`.padEnd(40, "x");
    const revoked = await makeInvitation(workspace.id, actor.email, { token: oldToken });
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    const locker = await pool.connect();
    let revokeRace: PromiseSettledResult<unknown>[];
    try {
      await locker.query("BEGIN");
      await locker.query('SELECT "id" FROM "Workspace" WHERE "id" = $1 FOR UPDATE', [workspace.id]);
      const accepting = acceptWorkspaceInvitation(actorId, oldToken);
      assert.equal(await awaitWorkspaceLockWaiters(pool, 1), true, "acceptance must wait behind the workspace lock");
      const revoking = revokeWorkspaceInvitation(listOwnerId, workspace.id, revoked);
      assert.equal(await awaitWorkspaceLockWaiters(pool, 2), true, "revoke must queue behind the same workspace lock");
      const race = Promise.allSettled([accepting, revoking]);
      await locker.query("COMMIT");
      revokeRace = await race;
    } finally {
      await locker.query("ROLLBACK").catch(() => undefined);
      locker.release();
      await pool.end();
    }
    const accepted = revokeRace.some((item) => item.status === "fulfilled" && isInvitationAcceptance(item.value));
    const status = await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: revoked }, select: { status: true } });
    assert.equal(status.status, accepted ? "ACCEPTED" : "REVOKED");
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: actorId } }), accepted ? 1 : 0);

    const resendToken = `resend-token-${suffix}`.padEnd(40, "x");
    const resent = await makeInvitation(workspace.id, actor.email, { token: resendToken });
    const resendPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    const resendLocker = await resendPool.connect();
    let resendRace: PromiseSettledResult<unknown>[];
    try {
      await resendLocker.query("BEGIN");
      await resendLocker.query('SELECT "id" FROM "Workspace" WHERE "id" = $1 FOR UPDATE', [workspace.id]);
      const accepting = acceptWorkspaceInvitation(actorId, resendToken);
      assert.equal(await awaitWorkspaceLockWaiters(resendPool, 1), true, "acceptance must wait behind the workspace lock");
      const resending = renewWorkspaceInvitation(listOwnerId, workspace.id, resent);
      assert.equal(await awaitWorkspaceLockWaiters(resendPool, 2), true, "resend must queue behind the same workspace lock");
      const race = Promise.allSettled([accepting, resending]);
      await resendLocker.query("COMMIT");
      resendRace = await race;
    } finally {
      await resendLocker.query("ROLLBACK").catch(() => undefined);
      resendLocker.release();
      await resendPool.end();
    }
    const acceptWon = resendRace.some((item) => item.status === "fulfilled" && isInvitationAcceptance(item.value));
    if (acceptWon) {
      assert.equal((await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: resent }, select: { status: true } })).status, "ACCEPTED");
      assert.equal(resendRace[1]?.status, "rejected");
    } else {
      assert.equal((await prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: resent }, select: { status: true } })).status, "PENDING");
      await assert.rejects(acceptWorkspaceInvitation(actorId, resendToken), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
      assert.equal(resendRace[1]?.status, "fulfilled");
    }
  });

  it("enforces owner invariants in the database and serializes two-owner demotions", async () => {
    const workspace = await makeWorkspace(actorId, `wd-owner-trigger-${suffix}`);
    await prisma.workspaceMember.create({ data: { id: `wd_second_owner_${suffix}`, workspaceId: workspace.id, userId: otherId, role: "OWNER" } });
    const ownerA = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: actorId } } });
    const ownerB = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: otherId } } });
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    const locker = await pool.connect();
    let demotions: PromiseSettledResult<unknown>[];
    try {
      await locker.query("BEGIN");
      await locker.query('SELECT "id" FROM "Workspace" WHERE "id" = $1 FOR UPDATE', [workspace.id]);
      const first = updateMemberRoleForSettings(actorId, workspace.id, ownerB.id, "MEMBER");
      const second = updateMemberRoleForSettings(otherId, workspace.id, ownerA.id, "MEMBER");
      assert.equal(await awaitWorkspaceLockWaiters(pool, 2), true, "both owner demotions must queue behind the held workspace lock");
      const outcomes = Promise.allSettled([first, second]);
      await locker.query("COMMIT");
      demotions = await outcomes;
    } finally {
      await locker.query("ROLLBACK").catch(() => undefined);
      locker.release();
      await pool.end();
    }
    assert.equal(demotions.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, role: "OWNER" } }), 1);
    const remainingOwner = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: workspace.id, role: "OWNER" } });
    await assert.rejects(prisma.workspaceMember.update({ where: { id: remainingOwner.id }, data: { role: "MEMBER" } }));
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, role: "OWNER" } }), 1);
  });

  it("rechecks an Admin after a member mutation waits on the Workspace lock", async () => {
    const workspace = await makeWorkspace(listOwnerId, `wd-stale-admin-${suffix}`);
    await prisma.workspaceMember.createMany({ data: [
      { id: `wd_stale_admin_${suffix}`, workspaceId: workspace.id, userId: actorId, role: "ADMIN" },
      { id: `wd_stale_target_${suffix}`, workspaceId: workspace.id, userId: otherId, role: "MEMBER" },
    ] });
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
    const locker = await pool.connect();
    try {
      await locker.query("BEGIN");
      await locker.query('SELECT "id" FROM "Workspace" WHERE "id" = $1 FOR UPDATE', [workspace.id]);
      const mutation = removeMemberForSettings(actorId, workspace.id, `wd_stale_target_${suffix}`);
      let waiting = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FROM "Workspace"%FOR UPDATE%'`);
        if (Number(result.rows[0]?.count) > 0) { waiting = true; break; }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      assert.equal(waiting, true, "member mutation should be blocked on the held workspace row");
      await locker.query('UPDATE "WorkspaceMember" SET "role" = \'MEMBER\' WHERE "workspaceId" = $1 AND "userId" = $2', [workspace.id, actorId]);
      await locker.query("COMMIT");
      await assert.rejects(mutation, (error: unknown) => error instanceof ServiceError && error.statusCode === 403);
      assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: otherId } }), 1);
    } finally {
      await locker.query("ROLLBACK").catch(() => undefined);
      locker.release();
      await pool.end();
    }
  });

  it("preserves an Owner when ownership transfer races account deletion", async () => {
    const transferOwnerId = `wd_transfer_owner_${suffix}`;
    additionalUserIds.add(transferOwnerId);
    await prisma.user.create({ data: { id: transferOwnerId, email: `${transferOwnerId}@example.test`, emailVerified: true } });
    const workspace = await makeWorkspace(transferOwnerId, `wd-transfer-delete-${suffix}`);
    await prisma.workspaceMember.create({ data: { id: `wd_transfer_target_${suffix}`, workspaceId: workspace.id, userId: otherId, role: "MEMBER" } });
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    const locker = await pool.connect();
    const deletionClient = await pool.connect();
    try {
      await locker.query("BEGIN");
      await locker.query('SELECT "id" FROM "Workspace" WHERE "id" = $1 FOR UPDATE', [workspace.id]);
      const transfer = transferOwnershipForSettings(transferOwnerId, workspace.id, { targetMemberId: `wd_transfer_target_${suffix}`, confirmationSlug: workspace.slug });
      let waiting = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
        if (Number(result.rows[0]?.count) > 0) { waiting = true; break; }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      assert.equal(waiting, true, "ownership transfer should be waiting on the workspace lock");
      await deletionClient.query("BEGIN");
      await deletionClient.query('DELETE FROM "User" WHERE "id" = $1', [transferOwnerId]);
      const deletion = deletionClient.query("COMMIT");
      let bothWaiting = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
        if (Number(result.rows[0]?.count) >= 2) { bothWaiting = true; break; }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      assert.equal(bothWaiting, true, "account deletion should reach the owner-invariant trigger behind the transfer lock");
      const outcomes = Promise.allSettled([transfer, deletion]);
      await locker.query("COMMIT");
      await outcomes;
      assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, role: "OWNER" } }), 1);
      assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: otherId, role: "OWNER" } }), 1);
    } finally {
      await deletionClient.query("ROLLBACK").catch(() => undefined);
      deletionClient.release();
      await locker.query("ROLLBACK").catch(() => undefined);
      locker.release();
      await pool.end();
    }
  });

  it("applies the Owner-only role policy and invitation cursor pagination", async () => {
    const workspace = await makeWorkspace(actorId, `wd-role-policy-${suffix}`);
    await prisma.workspaceMember.createMany({ data: [
      { id: `wd_policy_admin_${suffix}`, workspaceId: workspace.id, userId: otherId, role: "ADMIN" },
      { id: `wd_policy_admin2_${suffix}`, workspaceId: workspace.id, userId: unverifiedId, role: "ADMIN" },
    ] });
    await assert.rejects(createWorkspaceInvitation(otherId, workspace.id, { email: `third-${suffix}@example.test`, role: "ADMIN" }), (error: unknown) => error instanceof ServiceError && error.statusCode === 403);
    const adminTarget = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: unverifiedId } } });
    await assert.rejects(removeMemberForSettings(otherId, workspace.id, adminTarget.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 403);
    for (let index = 0; index < 51; index += 1) {
      await prisma.workspaceInvitation.create({ data: {
        id: `wd_page_${suffix}_${index}`, workspaceId: workspace.id,
        emailNormalized: `page-${index}-${suffix}@example.test`, role: "MEMBER",
        tokenHash: `${suffix}${String(index).padStart(64 - suffix.length, "0")}`,
        status: "REVOKED", revokedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000), invitedById: actorId,
      } });
    }
    const first = await listWorkspaceInvitations(actorId, workspace.id, "ALL");
    assert.equal(first.invitations.length, 50);
    assert.ok(first.nextCursor);
    const second = await listWorkspaceInvitations(actorId, workspace.id, "ALL", { cursor: first.nextCursor! });
    assert.equal(second.invitations.length, 1);
    assert.equal(first.invitations.some((row) => row.id === second.invitations[0]?.id), false);
  });

  it("enforces per-workspace and per-address invitation quotas", async () => {
    const workspace = await makeWorkspace(listOwnerId, `wd-invite-workspace-quota-${suffix}`);
    for (let index = 0; index < 50; index += 1) {
      await createWorkspaceInvitation(listOwnerId, workspace.id, { email: `quota-${index}-${suffix}@example.test`, role: "MEMBER" });
    }
    await assert.rejects(createWorkspaceInvitation(listOwnerId, workspace.id, { email: `quota-last-${suffix}@example.test`, role: "MEMBER" }), (error: unknown) => error instanceof ServiceError && error.statusCode === 429);

    const sharedEmail = `shared-quota-${suffix}@example.test`;
    for (let index = 0; index < 3; index += 1) {
      const otherWorkspace = await makeWorkspace(listOwnerId, `wd-invite-email-quota-${suffix}-${index}`);
      await createWorkspaceInvitation(listOwnerId, otherWorkspace.id, { email: sharedEmail, role: "MEMBER" });
    }
    const fourthWorkspace = await makeWorkspace(listOwnerId, `wd-invite-email-quota-${suffix}-fourth`);
    await assert.rejects(createWorkspaceInvitation(listOwnerId, fourthWorkspace.id, { email: sharedEmail, role: "MEMBER" }), (error: unknown) => error instanceof ServiceError && error.statusCode === 429);
  });

  it("lists only verified matching invitations, omits repository count on cold access cache, and orders the active workspace first", async () => {
    const listSubjectId = `wd_list_subject_${suffix}`;
    additionalUserIds.add(listSubjectId);
    await prisma.user.create({ data: { id: listSubjectId, email: `${listSubjectId}@example.test`, emailVerified: true } });
    const older = await makeWorkspace(listOwnerId, `wd-list-old-${suffix}`);
    const active = await makeWorkspace(listOwnerId, `wd-list-active-${suffix}`);
    await prisma.workspaceMember.createMany({ data: [
      { id: `wd_list_actor_old_${suffix}`, workspaceId: older.id, userId: listSubjectId, role: "MEMBER" },
      { id: `wd_list_actor_active_${suffix}`, workspaceId: active.id, userId: listSubjectId, role: "MEMBER" },
    ] });
    const repository = await prisma.repository.create({ data: { workspaceId: older.id, owner: "example", name: `repo-${suffix}`, fullName: `example/repo-${suffix}`, defaultBranch: "main", visibility: "PRIVATE" } });
    repositoryIds.add(repository.id);
    await prisma.account.create({ data: { id: `wd_account_${suffix}`, accountId: `wd_${suffix}`, providerId: "github", userId: actorId, scope: "read:user" } });
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: listSubjectId }, select: { email: true } });
    const pendingId = await makeInvitation(active.id, actor.email, { invitedById: listOwnerId });
    clearRepositoryAccessCache(listSubjectId);
    const data = await getWorkspaceDirectoryForUser(listSubjectId, undefined, { activeWorkspaceId: active.id });
    assert.equal(data.mode, "returning");
    assert.equal(data.lastUsedWorkspaceId, active.id);
    assert.equal(data.workspaces[0]?.id, active.id);
    assert.equal(data.workspaces.find((workspace) => workspace.id === older.id)?.repositoryCount, null);
    assert.deepEqual(data.invitations.map((invitation) => invitation.id), [pendingId]);
    assert.equal("tokenHash" in (data.invitations[0] as object), false);
  });

  it("shows invite-only accounts in returning mode and hides a removed inviter's name", async () => {
    const emptyUserId = `wd_empty_${suffix}`;
    await prisma.user.create({ data: { id: emptyUserId, email: `wd-empty-${suffix}@example.test`, name: "No Workspace User", emailVerified: true } });
    const workspace = await makeWorkspace(otherId, `wd-invite-only-${suffix}`);
    const invitationId = await makeInvitation(workspace.id, `wd-empty-${suffix}@example.test`);
    await prisma.workspaceInvitation.update({ where: { id: invitationId }, data: { invitedById: actorId } });
    const data = await getWorkspaceDirectoryForUser(emptyUserId);
    assert.equal(data.mode, "returning");
    assert.deepEqual(data.workspaces, []);
    assert.equal(data.invitations[0]?.inviterName, "A teammate");
    await prisma.user.delete({ where: { id: emptyUserId } });
  });

  it("opens member workspaces and returns 404 for non-members", async () => {
    const workspace = await makeWorkspace(actorId, `wd-open-${suffix}`);
    const destination = await openWorkspaceForUser(actorId, workspace.id);
    assert.equal(destination, `/dashboard?workspace=${encodeURIComponent(workspace.id)}`);
    await assert.rejects(openWorkspaceForUser(otherId, workspace.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
  });

  it("rejects member, invitation, repository, revision, and investigation IDs from another workspace", async () => {
    const workspaceA = await makeWorkspace(actorId, `wd-scope-a-${suffix}`);
    const workspaceB = await makeWorkspace(otherId, `wd-scope-b-${suffix}`);
    const foreignMember = await prisma.workspaceMember.create({ data: { workspaceId: workspaceB.id, userId: unverifiedId, role: "MEMBER" } });
    const foreignInvitation = await makeInvitation(workspaceB.id, `foreign-${suffix}@example.test`, { invitedById: otherId });

    await assert.rejects(updateMemberRoleForSettings(actorId, workspaceA.id, foreignMember.id, "ADMIN"), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    await assert.rejects(removeMemberForSettings(actorId, workspaceA.id, foreignMember.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    await assert.rejects(revokeWorkspaceInvitation(actorId, workspaceA.id, foreignInvitation), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    await assert.rejects(renewWorkspaceInvitation(actorId, workspaceA.id, foreignInvitation), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);

    const foreignRepository = await prisma.repository.create({
      data: { workspaceId: workspaceB.id, provider: "GITHUB", owner: "scope-test", name: `foreign-${suffix}`, fullName: `scope-test/foreign-${suffix}`, defaultBranch: "main", visibility: "PRIVATE" },
    });
    const localRepository = await prisma.repository.create({
      data: { workspaceId: workspaceA.id, provider: "GITHUB", owner: "scope-test", name: `local-${suffix}`, fullName: `scope-test/local-${suffix}`, defaultBranch: "main", visibility: "PRIVATE" },
    });
    repositoryIds.add(foreignRepository.id);
    repositoryIds.add(localRepository.id);
    await assert.rejects(getRepositoryForWorkspace(actorId, workspaceA.id, foreignRepository.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
    await assert.rejects(listRepositoryRevisions(actorId, workspaceA.id, foreignRepository.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);

    const localRevision = await prisma.repositoryRevision.create({ data: { repositoryId: localRepository.id, commitSha: `local-${suffix}`, branch: "main" } });
    const foreignRevision = await prisma.repositoryRevision.create({ data: { repositoryId: foreignRepository.id, commitSha: `foreign-${suffix}`, branch: "main" } });
    revisionIds.add(localRevision.id);
    revisionIds.add(foreignRevision.id);
    assert.ok(localRevision.id);
    await assert.rejects(
      getRepositoryEvolutionRevisionDetail(actorId, workspaceA.id, localRepository.id, foreignRevision.id, {
        db: prisma,
        canRead: async () => ({ allowed: true, revoked: false, unavailable: false }),
      }),
      (error: unknown) => error instanceof ServiceError && error.statusCode === 404,
    );

    const foreignInvestigation = await prisma.investigation.create({
      data: { workspaceId: workspaceB.id, repositoryId: foreignRepository.id, createdById: otherId, title: `Foreign investigation ${suffix}` },
    });
    investigationIds.add(foreignInvestigation.id);
    await assert.rejects(getInvestigationForWorkspace(actorId, workspaceA.id, foreignInvestigation.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);

    await assert.rejects(
      prisma.repositoryIndexJob.create({ data: { workspaceId: workspaceA.id, repositoryId: foreignRepository.id, requestedByUserId: actorId, kind: "WORKSPACE_REINDEX" } }),
      (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "P2003",
      "the composite repository/workspace foreign key must reject a job scoped to the wrong workspace",
    );
  });

  it("reports invalid reserved slugs rather than availability", async () => {
    const result = await checkDirectoryWorkspaceSlug("workspaces");
    assert.deepEqual(result, { valid: false, available: false, message: "That workspace slug is reserved." });
  });
});
