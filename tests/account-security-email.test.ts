import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ResendEmailSender } from "../src/lib/services/invitation-email-service";

describe("security email notifications", () => {
  it("sends an idempotent password-change notice without password data", async () => {
    let requestHeaders: Headers | undefined;
    let payload: Record<string, unknown> | undefined;
    const sender = new ResendEmailSender("test-key", "RepoTapestry <security@example.test>", async (_url, init) => {
      requestHeaders = new Headers(init?.headers);
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    await sender.send({ kind: "password-changed", to: "maya@example.test", idempotencyKey: "security-password-event-1" });
    assert.equal(requestHeaders?.get("idempotency-key"), "security-password-event-1");
    assert.equal(payload?.subject, "Your RepoTapestry password was changed");
    assert.match(String(payload?.text), /password was changed/);
    assert.equal(JSON.stringify(payload).includes("currentPassword"), false);
    assert.equal(JSON.stringify(payload).includes("newPassword"), false);
  });
});
