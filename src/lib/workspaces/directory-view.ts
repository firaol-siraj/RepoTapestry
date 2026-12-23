import type { WorkspaceRole } from "@/generated/prisma/enums";

export type WorkspaceDirectoryMode = "first-run" | "returning";

export function getWorkspaceDirectoryMode(
  workspaceCount: number,
  pendingInvitationCount: number,
): WorkspaceDirectoryMode {
  return workspaceCount === 0 && pendingInvitationCount === 0
    ? "first-run"
    : "returning";
}

export function formatWorkspaceRelativeTime(
  value: Date | string,
  now = Date.now(),
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const elapsed = Math.max(0, now - date.getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatInvitationExpiry(
  value: Date | string,
  now = Date.now(),
): string {
  const expiresAt = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(expiresAt.getTime())) return "Expires soon";
  const remaining = Math.max(0, expiresAt.getTime() - now);
  if (remaining < 86_400_000) return "Expires today";
  const days = Math.floor(remaining / 86_400_000);
  if (days === 1) return "Expires in 1 day";
  return `Expires in ${days} days`;
}

export function workspaceInitial(name: string): string {
  const normalized = name.trim();
  if (!normalized) return "?";
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return segmenter.segment(normalized)[Symbol.iterator]().next().value?.segment?.toLocaleUpperCase() ?? "?";
  }
  return Array.from(normalized)[0]?.toLocaleUpperCase() ?? "?";
}

export function pluralWorkspaceCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function workspaceSlugCandidate(slug: string, suffix: number): string {
  const tail = `-${suffix}`;
  const base = slug.slice(0, 40 - tail.length).replace(/-+$/g, "");
  return `${base || "workspace"}${tail}`;
}

export function workspaceRoleBadgeClass(role: WorkspaceRole): string {
  switch (role) {
    case "OWNER":
      return "border-[#e5e3ee] bg-[#f0eff6] text-[#14131f]";
    case "ADMIN":
      return "border-[#c7cbf7] bg-[#eef0ff] text-[#2a2fc9]";
    case "MEMBER":
      return "border-[#e5e3ee] bg-[#f0eff6] text-[#5d5c70]";
  }
}
