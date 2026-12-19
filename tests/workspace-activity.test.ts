import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { memberActivityUpdate } from "../src/lib/services/workspace-activity-service";

describe("workspace member activity", () => {
  it("updates only memberships whose last activity is at least five minutes old", () => {
    const now = new Date("2026-12-19T12:00:00.000Z");
    const update = memberActivityUpdate("user-1", now);
    assert.equal(update.where.userId, "user-1");
    assert.deepEqual(update.where.OR, [
      { lastActiveAt: null },
      { lastActiveAt: { lte: new Date("2026-12-19T11:55:00.000Z") } },
    ]);
    assert.equal(update.data.lastActiveAt, now);
  });
});
