import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findPendingMigrations } from "../src/lib/services/migration-status-service";

describe("findPendingMigrations", () => {
  it("returns local migrations that have not completed", () => {
    assert.deepEqual(
      findPendingMigrations(
        ["001_init", "002_code_search", "003_evolution"],
        ["001_init"],
      ),
      ["002_code_search", "003_evolution"],
    );
  });

  it("returns no pending migrations when the database is current", () => {
    assert.deepEqual(
      findPendingMigrations(["001_init", "002_code_search"], ["001_init", "002_code_search"]),
      [],
    );
  });
});
