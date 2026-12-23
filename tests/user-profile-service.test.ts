import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UserProfileDb } from "../src/lib/services/user-profile-service";
import { updateOwnProfileName } from "../src/lib/services/user-profile-service";

describe("personal profile updates", () => {
  it("updates only the user id supplied by the authenticated server caller", async () => {
    const users = new Map([
      ["user-a", "Alice"],
      ["user-b", "Bob"],
    ]);
    let updateWhere: { id: string } | undefined;
    const db = {
      user: {
        update: async ({ where, data }: { where: { id: string }; data: { name: string } }) => {
          updateWhere = where;
          assert.ok(users.has(where.id));
          users.set(where.id, data.name);
          return { name: data.name };
        },
      },
    } as unknown as UserProfileDb;

    await updateOwnProfileName("user-b", { name: "Robert" }, db);

    assert.deepEqual(updateWhere, { id: "user-b" });
    assert.equal(users.get("user-b"), "Robert");
    assert.equal(users.get("user-a"), "Alice");
  });

  it("rejects a client-supplied target user id", async () => {
    let writes = 0;
    const db = {
      user: { update: async () => { writes += 1; return { name: "" }; } },
    } as unknown as UserProfileDb;

    await assert.rejects(
      () => updateOwnProfileName("user-b", { userId: "user-a", name: "Mallory" }, db),
    );
    assert.equal(writes, 0);
  });

  it("rejects blank names and trims valid input", async () => {
    let stored = "";
    const db = {
      user: { update: async ({ data }: { data: { name: string } }) => { stored = data.name; return { name: stored }; } },
    } as unknown as UserProfileDb;

    await assert.rejects(() => updateOwnProfileName("user-b", { name: "  " }, db));
    assert.deepEqual(await updateOwnProfileName("user-b", { name: "  Maya Lin  " }, db), { name: "Maya Lin" });
    assert.equal(stored, "Maya Lin");
  });
});
