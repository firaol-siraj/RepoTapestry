import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SETTINGS_ACTIONS, can, type SettingsAction, type SettingsRole } from "../src/lib/settings/permissions";

const expected: Record<SettingsAction, readonly SettingsRole[]> = {
  VIEW_SETTINGS: ["OWNER", "ADMIN", "MEMBER"],
  EDIT_SETTINGS: ["OWNER", "ADMIN"],
  RECONNECT_OWN_GITHUB: ["OWNER", "ADMIN", "MEMBER"],
  DISCONNECT_WORKSPACE_GITHUB: ["OWNER"],
  MANAGE_INVITATIONS: ["OWNER", "ADMIN"],
  MANAGE_MEMBER_ROLES: ["OWNER"],
  REMOVE_MEMBERS: ["OWNER", "ADMIN"],
  TRANSFER_OWNERSHIP: ["OWNER"],
  DELETE_WORKSPACE: ["OWNER"],
  DELETE_SAVED_INVESTIGATIONS: ["OWNER"],
  MANAGE_GITHUB_REPOSITORIES: ["OWNER", "ADMIN"],
  INDEX_REPOSITORIES: ["OWNER", "ADMIN"],
  RUN_AI_INVESTIGATIONS: ["OWNER", "ADMIN", "MEMBER"],
};

describe("workspace settings permission matrix", () => {
  for (const action of SETTINGS_ACTIONS) {
    for (const role of ["OWNER", "ADMIN", "MEMBER"] as const) {
      it(`${role} ${expected[action].includes(role) ? "can" : "cannot"} ${action}`, () => {
        assert.equal(can(role, action), expected[action].includes(role));
      });
    }
  }
});
