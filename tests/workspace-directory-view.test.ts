import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { slugifyWorkspaceName } from "../src/lib/validation/workspace";
import { settingsWorkspaceSlugSchema } from "../src/lib/validation/workspace-settings";
import {
  formatInvitationExpiry,
  formatWorkspaceRelativeTime,
  getWorkspaceDirectoryMode,
  pluralWorkspaceCount,
  workspaceInitial,
  workspaceRoleBadgeClass,
  workspaceSlugCandidate,
} from "../src/lib/workspaces/directory-view";

describe("workspace directory display helpers", () => {
  it("slugifies names and applies the Settings slug validator and reserved words", () => {
    assert.equal(slugifyWorkspaceName("  Acme   Engineering! "), "acme-engineering");
    assert.equal(settingsWorkspaceSlugSchema.safeParse("acme-eng").success, true);
    assert.equal(settingsWorkspaceSlugSchema.safeParse("two--hyphens").success, false);
    assert.equal(settingsWorkspaceSlugSchema.safeParse("workspaces").success, false);
  });

  it("makes bounded, valid taken-slug suggestions", () => {
    assert.equal(workspaceSlugCandidate("acme-eng", 2), "acme-eng-2");
    const long = workspaceSlugCandidate("a".repeat(40), 12);
    assert.equal(long.length, 40);
    assert.equal(settingsWorkspaceSlugSchema.safeParse(long).success, true);
  });

  it("chooses first run only when memberships and pending invitations are both empty", () => {
    assert.equal(getWorkspaceDirectoryMode(0, 0), "first-run");
    assert.equal(getWorkspaceDirectoryMode(0, 1), "returning");
    assert.equal(getWorkspaceDirectoryMode(1, 0), "returning");
  });

  it("formats relative activity and invitation expiry at the boundary", () => {
    const now = Date.UTC(2026, 11, 21, 9, 0, 0);
    assert.equal(formatWorkspaceRelativeTime(new Date(now - 20_000), now), "just now");
    assert.equal(formatWorkspaceRelativeTime(new Date(now - 8 * 60_000), now), "8m ago");
    assert.equal(formatWorkspaceRelativeTime(new Date(now - 4 * 60 * 60_000), now), "4h ago");
    assert.equal(formatWorkspaceRelativeTime(new Date(now - 3 * 86_400_000), now), "3d ago");
    assert.equal(formatInvitationExpiry(new Date(now + 5_000), now), "Expires today");
    assert.equal(formatInvitationExpiry(new Date(now + 86_400_000), now), "Expires in 1 day");
    assert.equal(formatInvitationExpiry(new Date(now + 5 * 86_400_000), now), "Expires in 5 days");
  });

  it("uses correct plural labels, grapheme initials and role badge mapping", () => {
    assert.equal(pluralWorkspaceCount(1, "workspace"), "1 workspace");
    assert.equal(pluralWorkspaceCount(2, "workspace"), "2 workspaces");
    assert.equal(pluralWorkspaceCount(1, "repository", "repositories"), "1 repository");
    assert.equal(workspaceInitial("  🧑🏽‍💻 Repo "), "🧑🏽‍💻");
    assert.equal(workspaceInitial("東京"), "東");
    assert.match(workspaceRoleBadgeClass("OWNER"), /#14131f/);
    assert.match(workspaceRoleBadgeClass("ADMIN"), /#2a2fc9/);
    assert.match(workspaceRoleBadgeClass("MEMBER"), /#5d5c70/);
  });
});
