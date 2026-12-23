import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { prisma as PrismaClient } from "../src/lib/prisma";
import { ResendEmailSender } from "../src/lib/services/invitation-email-service";
import { acceptWorkspaceInvitation, generateWorkspaceInvitationToken, hashWorkspaceInvitationToken } from "../src/lib/services/workspace-members-service";
import { ServiceError } from "../src/lib/services/errors";

describe("workspace invitations", () => {
  it("uses 32 random bytes and stores only a non-reversible token digest", () => {
    const token = generateWorkspaceInvitationToken();
    assert.equal(Buffer.from(token, "base64url").byteLength, 32);
    const digest = hashWorkspaceInvitationToken(token);
    assert.equal(digest.length, 64);
    assert.notEqual(digest, token);
    assert.equal(hashWorkspaceInvitationToken(token), digest);
  });

  it("sends one escaped message through the Resend HTTP API with a stable idempotency key", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const sender = new ResendEmailSender("secret-api-key", "RepoTapestry <invites@example.test>", async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response("{\"id\":\"message-1\"}", { status: 200 });
    });
    await sender.send({
      to: "member@example.test",
      workspaceName: "<Acme & Co>",
      invitationUrl: "https://example.test/invite/token",
      idempotencyKey: "workspace-invitation/send-1",
    });
    assert.equal(capturedUrl, "https://api.resend.com/emails");
    const headers = new Headers(capturedInit?.headers);
    assert.equal(headers.get("Idempotency-Key"), "workspace-invitation/send-1");
    assert.equal(headers.get("Authorization"), "Bearer secret-api-key");
    const body = JSON.parse(String(capturedInit?.body)) as { to: string[]; html: string; text: string };
    assert.deepEqual(body.to, ["member@example.test"]);
    assert.ok(body.html.includes("&lt;Acme &amp; Co&gt;"));
    assert.ok(!body.html.includes("<Acme & Co>"));
    assert.ok(body.text.includes("https://example.test/invite/token"));
  });

  it("fails closed when Resend rejects a message without exposing provider content", async () => {
    const sender = new ResendEmailSender("secret-api-key", "RepoTapestry <invites@example.test>", async () => new Response("recipient@example.test private provider details", { status: 429 }));
    await assert.rejects(
      sender.send({ to: "member@example.test", workspaceName: "Acme", invitationUrl: "https://example.test/invite/token", idempotencyKey: "send-2" }),
      (error: unknown) => error instanceof Error && error.message === "Email provider returned HTTP 429." && !error.message.includes("recipient"),
    );
  });

  it("rejects unverified accounts without marking them verified, regardless of email delivery", async () => {
    for (const emailDeliveredAt of [null, new Date()]) {
      const token = generateWorkspaceInvitationToken();
      const invitation = {
        id: "invitation-1",
        workspaceId: "workspace-1",
        emailNormalized: "member@example.test",
        role: "MEMBER",
        tokenHash: hashWorkspaceInvitationToken(token),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 60_000),
        emailDeliveredAt,
        workspace: { id: "workspace-1", slug: "acme-eng", defaultLandingPage: "OVERVIEW" },
      };
      const tx = {
        $queryRaw: async () => [],
        workspaceInvitation: {
          findUnique: async () => invitation,
          update: async () => ({}),
        },
        user: { findUnique: async () => ({ id: "member-1", email: "MEMBER@example.test", emailVerified: false }), update: async () => { assert.fail("acceptance must not verify email"); } },
        workspaceMember: {
          findUnique: async () => null,
          upsert: async () => ({}),
        },
        workspaceAuditLog: { create: async () => ({}) },
      };
      const db = {
        workspaceInvitation: { findUnique: async () => invitation },
        user: { findUnique: async () => ({ id: "member-1", email: "MEMBER@example.test", emailVerified: false }) },
        $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx),
      } as unknown as typeof PrismaClient;

      await assert.rejects(
        acceptWorkspaceInvitation("member-1", token, db),
        (error: unknown) => error instanceof ServiceError && error.statusCode === 403,
      );
    }
  });
});
