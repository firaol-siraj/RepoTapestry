export type SettingsRole = "OWNER" | "ADMIN" | "MEMBER";

export const SETTINGS_ACTIONS = [
  "VIEW_SETTINGS",
  "EDIT_SETTINGS",
  "RECONNECT_OWN_GITHUB",
  "DISCONNECT_WORKSPACE_GITHUB",
  "MANAGE_INVITATIONS",
  "MANAGE_MEMBER_ROLES",
  "REMOVE_MEMBERS",
  "TRANSFER_OWNERSHIP",
  "DELETE_WORKSPACE",
  "DELETE_SAVED_INVESTIGATIONS",
  // These operations are described by the role definitions in 00-common.md.
  "MANAGE_GITHUB_REPOSITORIES",
  "INDEX_REPOSITORIES",
  "RUN_AI_INVESTIGATIONS",
] as const;

export type SettingsAction = (typeof SETTINGS_ACTIONS)[number];

const PERMISSIONS: Readonly<Record<SettingsAction, readonly SettingsRole[]>> = {
  VIEW_SETTINGS: ["OWNER", "ADMIN", "MEMBER"],
  EDIT_SETTINGS: ["OWNER", "ADMIN"],
  RECONNECT_OWN_GITHUB: ["OWNER", "ADMIN", "MEMBER"],
  DISCONNECT_WORKSPACE_GITHUB: ["OWNER"],
  MANAGE_INVITATIONS: ["OWNER", "ADMIN"],
  MANAGE_MEMBER_ROLES: ["OWNER", "ADMIN"],
  REMOVE_MEMBERS: ["OWNER", "ADMIN"],
  TRANSFER_OWNERSHIP: ["OWNER"],
  DELETE_WORKSPACE: ["OWNER"],
  DELETE_SAVED_INVESTIGATIONS: ["OWNER"],
  MANAGE_GITHUB_REPOSITORIES: ["OWNER", "ADMIN"],
  INDEX_REPOSITORIES: ["OWNER", "ADMIN"],
  RUN_AI_INVESTIGATIONS: ["OWNER", "ADMIN", "MEMBER"],
};

/** Shared role policy. Server services must enforce this before mutations. */
export function can(role: SettingsRole, action: SettingsAction): boolean {
  return PERMISSIONS[action].includes(role);
}
