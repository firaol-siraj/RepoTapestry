import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ServiceError } from "../src/lib/services/errors";
import type { AccountManagementDb } from "../src/lib/services/account-management-service";
import { assertAccountDeletionAllowed } from "../src/lib/services/account-management-service";

describe("account deletion workspace ownership guard", () => {
  it("allows deletion when the user does not own a workspace", async () => {
    const queries: unknown[] = [];
    const db = {
      workspaceMember: {
        findFirst: async (query: unknown) => { queries.push(query); return null; },
      },
    } as unknown as AccountManagementDb;

    await assertAccountDeletionAllowed("user-member", db);
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0], {
      where: { userId: "user-member", role: "OWNER" },
      select: { id: true },
    });
  });

  it("blocks deletion while the user owns any workspace", async () => {
    const db = {
      workspaceMember: { findFirst: async () => ({ id: "membership-owner" }) },
    } as unknown as AccountManagementDb;

    await assert.rejects(
      () => assertAccountDeletionAllowed("user-owner", db),
      (error: unknown) => error instanceof ServiceError
        && error.code === "CONFLICT"
        && error.statusCode === 409
        && /transfer workspace ownership/i.test(error.message),
    );
  });
});
