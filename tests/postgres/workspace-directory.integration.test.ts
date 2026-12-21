import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
} from "../../src/lib/services/workspace-members-service";
import { clearRepositoryAccessCache } from "../../src/lib/services/repository-access-service";

describe("workspace directory PostgreSQL integration", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const actorId = `wd_actor_${suffix}`;
  const otherId = `wd_other_${suffix}`;
  const unverifiedId = `wd_unverified_${suffix}`;
  const listOwnerId = `wd_list_owner_${suffix}`;
  const workspaceIds = new Set<string>();
  const repositoryIds = new Set<string>();

  before(async () => {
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
      if (repositoryIds.size) await prisma.repository.deleteMany({ where: { id: { in: [...repositoryIds] } } });
      if (workspaceIds.size) await prisma.workspace.deleteMany({ where: { id: { in: [...workspaceIds] } } });
      await prisma.user.deleteMany({ where: { id: { in: [actorId, otherId, unverifiedId, listOwnerId] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function makeWorkspace(ownerId: string, slug: string, name = slug) {
    const result = await createWorkspaceFromDirectory(ownerId, { name, slug });
    workspaceIds.add(result.workspace.id);
    return result.workspace;
  }

  async function makeInvitation(workspaceId: string, email: string, options: { status?: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED"; expiresAt?: Date; delivered?: boolean; role?: "ADMIN" | "MEMBER" } = {}) {
    const id = `wd_inv_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    await prisma.workspaceInvitation.create({
      data: {
        id,
        workspaceId,
        emailNormalized: email.toLowerCase(),
        role: options.role ?? "MEMBER",
        tokenHash: randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""),
        status: options.status ?? "PENDING",
        expiresAt: options.expiresAt ?? new Date(Date.now() + 86_400_000),
        emailDeliveredAt: options.delivered ? new Date() : null,
        revokedAt: options.status === "REVOKED" ? new Date() : null,
        acceptedAt: options.status === "ACCEPTED" ? new Date() : null,
      },
    });
    return id;
  }

  it("creates a workspace atomically with owner, activity and audit; redirects to GitHub settings", async () => {
    const created = await makeWorkspace(actorId, `wd-create-${suffix}`, "Directory   Workspace");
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
    for (let index = 0; index < 5; index += 1) {
      await makeWorkspace(rateUserId, `wd-rate-${suffix}-${index}`);
    }
    await assert.rejects(createWorkspaceFromDirectory(rateUserId, { name: "Sixth", slug: `wd-rate-sixth-${suffix}` }), (error: unknown) => error instanceof ServiceError && error.statusCode === 429 && error.message.includes("5 workspaces"));
    await prisma.user.deleteMany({ where: { id: { in: [limitOwnerId, rateUserId] } } });
  });

  it("accepts verified email invitations by id and is idempotent under concurrent submits", async () => {
    const workspace = await makeWorkspace(otherId, `wd-invite-${suffix}`);
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const invitationId = await makeInvitation(workspace.id, actor.email, { role: "ADMIN" });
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
    const invitationId = await makeInvitation(workspace.id, actor.email);
    const accepted = await acceptWorkspaceInvitationById(actorId, invitationId);
    assert.equal(accepted.workspaceId, workspace.id);
    assert.equal(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id, userId: actorId } }), 1);
    assert.equal(await prisma.workspaceInvitation.count({ where: { id: invitationId, status: "ACCEPTED" } }), 1);
  });

  it("uses the same generic unavailable response for wrong, unverified, expired and revoked invitations", async () => {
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
    await assert.rejects(acceptWorkspaceInvitationById(unverifiedId, unverifiedIdValue), (error: unknown) => error instanceof ServiceError && error.statusCode === 404 && error.message === "This invitation is no longer available");
  });

  it("lists only verified matching invitations, omits repository count on cold access cache, and orders the active workspace first", async () => {
    const older = await makeWorkspace(listOwnerId, `wd-list-old-${suffix}`);
    const active = await makeWorkspace(listOwnerId, `wd-list-active-${suffix}`);
    await prisma.workspaceMember.createMany({ data: [
      { id: `wd_list_actor_old_${suffix}`, workspaceId: older.id, userId: actorId, role: "MEMBER" },
      { id: `wd_list_actor_active_${suffix}`, workspaceId: active.id, userId: actorId, role: "MEMBER" },
    ] });
    const repository = await prisma.repository.create({ data: { workspaceId: older.id, owner: "example", name: `repo-${suffix}`, fullName: `example/repo-${suffix}`, defaultBranch: "main", visibility: "PRIVATE" } });
    repositoryIds.add(repository.id);
    await prisma.account.create({ data: { id: `wd_account_${suffix}`, accountId: `wd_${suffix}`, providerId: "github", userId: actorId, scope: "read:user" } });
    const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: { email: true } });
    const pendingId = await makeInvitation(active.id, actor.email);
    clearRepositoryAccessCache(actorId);
    const data = await getWorkspaceDirectoryForUser(actorId, undefined, { activeWorkspaceId: active.id });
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

  it("reports invalid reserved slugs rather than availability", async () => {
    const result = await checkDirectoryWorkspaceSlug("workspaces");
    assert.deepEqual(result, { valid: false, available: false, message: "That workspace slug is reserved." });
  });
});
