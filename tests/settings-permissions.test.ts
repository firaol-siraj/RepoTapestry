import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { can, SETTINGS_ACTIONS, type SettingsAction, type SettingsRole } from "../src/lib/settings/permissions";

const expected: Record<SettingsRole, readonly SettingsAction[]> = {
  OWNER: SETTINGS_ACTIONS,
  ADMIN: [
    "VIEW_SETTINGS",
    "EDIT_SETTINGS",
    "RECONNECT_OWN_GITHUB",
    "MANAGE_INVITATIONS",
    "MANAGE_MEMBER_ROLES",
    "REMOVE_MEMBERS",
    "MANAGE_GITHUB_REPOSITORIES",
    "INDEX_REPOSITORIES",
    "RUN_AI_INVESTIGATIONS",
  ],
  MEMBER: ["VIEW_SETTINGS", "RECONNECT_OWN_GITHUB", "RUN_AI_INVESTIGATIONS"],
};

describe("settings permission matrix", () => {
  for (const role of ["OWNER", "ADMIN", "MEMBER"] as const) {
    for (const action of SETTINGS_ACTIONS) {
      it(`${role} ${expected[role].includes(action) ? "can" : "cannot"} ${action}`, () => {
        assert.equal(can(role, action), expected[role].includes(action));
      });
    }
  }
});
