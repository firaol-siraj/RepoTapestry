import type { SecuritySettingsData } from "@/components/settings/settings-security-page";

export function createSecuritySettingsFixture(): SecuritySettingsData {
  const now = Date.now();
  const ago = (milliseconds: number) => new Date(now - milliseconds).toISOString();
  return {
    name: "Maya Lin",
    email: "maya.lin@example.test",
    githubConnected: true,
    passwordEnabled: true,
    workspaces: [{ id: "preview-workspace", name: "Acme Engineering", slug: "acme-eng", role: "OWNER" }],
    sessions: [
      { id: "preview-current", createdAt: ago(3 * 60 * 60_000), lastActiveAt: ago(30_000), expiresAt: ago(-5 * 24 * 60 * 60_000), ipAddress: "192.0.2.42", userAgentLabel: "Chrome 131 on macOS", current: true },
      { id: "preview-safari", createdAt: ago(2 * 60 * 60_000), lastActiveAt: ago(2 * 60 * 60_000), expiresAt: ago(-4 * 24 * 60 * 60_000), ipAddress: "198.51.100.14", userAgentLabel: "Safari 18 on macOS", current: false },
      { id: "preview-mobile", createdAt: ago(3 * 24 * 60 * 60_000), lastActiveAt: ago(3 * 24 * 60 * 60_000), expiresAt: ago(-3 * 24 * 60 * 60_000), ipAddress: "203.0.113.8", userAgentLabel: "Safari 18 on iOS", current: false },
    ],
    events: [
      { id: "preview-event-1", type: "SIGNED_IN_GITHUB", ipAddress: "192.0.2.42", userAgentLabel: "Chrome 131 on macOS", createdAt: ago(2 * 60 * 60_000) },
      { id: "preview-event-2", type: "PASSWORD_CHANGED", ipAddress: "192.0.2.42", userAgentLabel: "Chrome 131 on macOS", createdAt: ago(14 * 24 * 60 * 60_000) },
      { id: "preview-event-3", type: "SESSION_REVOKED", ipAddress: "192.0.2.42", userAgentLabel: "Firefox 132 on Linux", createdAt: ago(21 * 24 * 60 * 60_000) },
    ],
  };
}
