"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchRepository,
  type DashboardSearchSelection,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
  type DashboardWorkspaceLink,
} from "@/components/dashboard/dashboard-sidebar";
import {
  ChevronDown,
  Copy,
  Ellipsis,
  LoaderCircle,
  Menu,
  Search,
  UserRound,
  X,
} from "lucide-react";
import { SettingsContentLayout } from "@/components/settings/settings-layout";
import {
  SettingsActionModal,
  SettingsBanner,
  SettingsDataTable,
  SettingsSegmentedControl,
  SettingsStatusBadge,
  SettingsToast,
} from "@/components/settings/settings-primitives";
import type {
  MembersDirectoryRole,
  SettingsInvitationRow,
  SettingsMemberRow,
  SettingsMembersData,
} from "@/lib/settings/members-fixture";
import { can } from "@/lib/settings/permissions";

type Tab = "members" | "invitations";
type MemberResponse = { members: SettingsMemberRow[]; nextCursor: string | null; total: number };
type InvitationResponse = { invitations: SettingsInvitationRow[]; pendingCount: number; total: number; nextCursor: string | null };
type PendingRoleChange = { member: SettingsMemberRow; role: MembersDirectoryRole };
type MenuState = { member: SettingsMemberRow; index: number } | null;

function payloadError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const error = payload.error;
    if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  }
  return fallback;
}

async function readResponse<T>(response: Response, fallback: string): Promise<T> {
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payloadError(payload, fallback));
  return payload as T;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0]![0]}${parts.at(-1)![0]}` : parts[0]?.slice(0, 2) ?? "?").toUpperCase();
}

function roleLabel(role: MembersDirectoryRole): string {
  return role[0] + role.slice(1).toLowerCase();
}

function activityLabel(member: SettingsMemberRow, now = new Date()): string {
  if (member.lastActiveAt) {
    const elapsed = now.getTime() - new Date(member.lastActiveAt).getTime();
    if (elapsed <= 5 * 60 * 1_000) return "Active now";
    const units: readonly [string, number][] = [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000]];
    const [unit, size] = units.find(([, amount]) => elapsed >= amount) ?? units.at(-1)!;
    return `Active ${Math.floor(elapsed / size)}${unit} ago`;
  }
  const joined = new Date(member.joinedAt);
  const year = joined.getFullYear() === now.getFullYear() ? undefined : "numeric";
  const joinedLabel = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", ...(year ? { year } : {}) }).format(joined);
  return `Joined ${joinedLabel}`;
}

function expiryLabel(invitation: SettingsInvitationRow, now = new Date()): string {
  if (invitation.status !== "PENDING") return invitation.status === "EXPIRED" ? "Expired" : "Revoked";
  const remainingDays = Math.max(0, Math.ceil((new Date(invitation.expiresAt).getTime() - now.getTime()) / 86_400_000));
  return remainingDays === 0 ? "Expires today" : `Expires in ${remainingDays} ${remainingDays === 1 ? "day" : "days"}`;
}

const MEMBER_TAB_OPTIONS = (memberCount: number, invitationCount: number) => [
  { value: "members" as const, label: `Members (${memberCount})` },
  { value: "invitations" as const, label: `Invitations (${invitationCount})` },
];

export function SettingsMembersPage({
  data: initialData,
  mode = "preview",
  previewHref = "/dashboard/settings/preview/members",
  repositories = [],
  workspaces = [],
}: {
  data: SettingsMembersData;
  mode?: "preview" | "live";
  previewHref?: string;
  repositories?: readonly DashboardSearchRepository[];
  workspaces?: readonly DashboardWorkspaceLink[];
}) {
  const router = useRouter();
  const [data, setData] = useState(initialData);
  const [members, setMembers] = useState(initialData.members);
  const [invitations, setInvitations] = useState(initialData.invitations);
  const [memberTotal, setMemberTotal] = useState(initialData.memberCount);
  const [invitationTotal, setInvitationTotal] = useState(initialData.pendingInvitationCount);
  const [invitationListTotal, setInvitationListTotal] = useState(initialData.invitations.length);
  const [invitationNextCursor, setInvitationNextCursor] = useState<string | null>(initialData.invitations.length === 50 ? initialData.invitations.at(-1)?.id ?? null : null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("members");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [invitationFilter, setInvitationFilter] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [modal, setModal] = useState<"invite" | "remove" | "transfer" | "leave" | null>(null);
  const [targetMember, setTargetMember] = useState<SettingsMemberRow | null>(null);
  const [pendingRoleChange, setPendingRoleChange] = useState<PendingRoleChange | null>(null);
  const [emailDraft, setEmailDraft] = useState("");
  const [inviteRole, setInviteRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [inviteLink, setInviteLink] = useState("");
  const [transferTarget, setTransferTarget] = useState("");
  const [confirmSlug, setConfirmSlug] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const [collapsed, setCollapsed] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [sidebarRepositoryId, setSidebarRepositoryId] = useState(repositories[0]?.id ?? "");
  const menuRef = useRef<HTMLDivElement>(null);
  const settingsTabsId = "settings-members-directory";
  const workspaceId = data.workspace.id;
  const basePath = `/api/workspaces/${encodeURIComponent(workspaceId)}`;
  const role = data.workspace.role;
  const isPreview = mode === "preview";
  const canManageInvitations = isPreview ? data.canManageInvitations : can(role, "MANAGE_INVITATIONS");
  const canManageRoles = isPreview ? data.canManageRoles : can(role, "MANAGE_MEMBER_ROLES");
  const canRemoveMembers = isPreview ? data.canRemoveMembers : can(role, "REMOVE_MEMBERS");
  const canTransferOwnership = isPreview ? data.canTransferOwnership : can(role, "TRANSFER_OWNERSHIP");
  const viewerMember = members.find((member) => member.userId === data.viewer.userId);
  const memberOptions = useMemo(() => MEMBER_TAB_OPTIONS(memberTotal, invitationTotal), [memberTotal, invitationTotal]);
  const sidebarRepositories = repositories.map(({ id, fullName }) => ({ id, fullName }));
  const selectedSidebarRepository = sidebarRepositories.find((repository) => repository.id === sidebarRepositoryId) ?? sidebarRepositories[0] ?? null;
  const workspaceLinks = workspaces.length ? workspaces : [{
    id: data.workspace.id,
    name: data.workspace.name,
    slug: data.workspace.slug,
    role: data.workspace.role,
  }];

  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    document.title = `${data.workspace.name} · Members Settings | RepoTapestry`;
  }, [data.workspace.name]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 240);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (isPreview || tab !== "members") return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (roleFilter !== "ALL") params.set("role", roleFilter);
    fetch(`${basePath}/members?${params}`, { cache: "no-store" })
      .then((response) => readResponse<MemberResponse>(response, "Unable to load workspace members."))
      .then((payload) => {
        if (cancelled) return;
        setMembers(payload.members);
        setMemberTotal(payload.total);
        setNextCursor(payload.nextCursor);
      })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load workspace members."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [basePath, debouncedQuery, isPreview, roleFilter, tab]);

  useEffect(() => {
    if (isPreview || tab !== "invitations") return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (invitationFilter !== "ALL") params.set("status", invitationFilter);
    fetch(`${basePath}/invitations?${params}`, { cache: "no-store" })
      .then((response) => readResponse<InvitationResponse>(response, "Unable to load workspace invitations."))
      .then((payload) => { if (!cancelled) { setInvitations(payload.invitations); setInvitationTotal(payload.pendingCount); setInvitationListTotal(payload.total); setInvitationNextCursor(payload.nextCursor); } })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load workspace invitations."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [basePath, invitationFilter, isPreview, tab]);

  async function reloadMembers(cursor?: string | null) {
    const params = new URLSearchParams();
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (roleFilter !== "ALL") params.set("role", roleFilter);
    if (cursor) params.set("cursor", cursor);
    const payload = await readResponse<MemberResponse>(await fetch(`${basePath}/members?${params}`, { cache: "no-store" }), "Unable to load workspace members.");
    setMembers((current) => cursor ? [...current, ...payload.members] : payload.members);
    setMemberTotal(payload.total);
    setNextCursor(payload.nextCursor);
  }

  async function reloadInvitations(cursor?: string | null) {
    const params = new URLSearchParams();
    if (invitationFilter !== "ALL") params.set("status", invitationFilter);
    if (cursor) params.set("cursor", cursor);
    const payload = await readResponse<InvitationResponse>(await fetch(`${basePath}/invitations?${params}`, { cache: "no-store" }), "Unable to load workspace invitations.");
    setInvitations((current) => cursor ? [...current, ...payload.invitations] : payload.invitations);
    setInvitationTotal(payload.pendingCount);
    setInvitationListTotal(payload.total);
    setInvitationNextCursor(payload.nextCursor);
  }

  function closeModal() {
    if (actionBusy) return;
    setModal(null);
    setTargetMember(null);
    setPendingRoleChange(null);
    setEmailDraft("");
    setInviteLink("");
    setConfirmSlug("");
    setError("");
  }

  async function createInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!emailDraft.trim()) { setError("Enter an email address."); return; }
    setActionBusy(true);
    try {
      if (isPreview) {
        const address = emailDraft.trim().toLowerCase();
        if (invitations.some((item) => item.email?.toLowerCase() === address && item.status === "PENDING")) throw new Error("An invitation is already pending for this email. Resend it instead.");
        const id = `preview-${Date.now()}`;
        setInvitations((current) => [{ id, email: address, role: inviteRole, status: "PENDING", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }, ...current]);
        setInvitationTotal((count) => count + 1);
        setInviteLink(`${window.location.origin}/invite/preview-${id}`);
        setToast("Invitation created. Copy the link to share it.");
      } else {
        const result = await readResponse<{ invitation: SettingsInvitationRow; inviteLink: string | null; delivery: "sent" | "not_configured" | "failed" }>(await fetch(`${basePath}/invitations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: emailDraft, role: inviteRole }) }), "Unable to create invitation.");
        setInvitations((current) => [result.invitation, ...current.filter((item) => item.id !== result.invitation.id)]);
        setInvitationTotal((count) => count + 1);
        setInviteLink(result.inviteLink ?? "");
        if (result.delivery === "sent") {
          setToast("Invitation email sent.");
          setModal(null);
          setEmailDraft("");
          setInviteLink("");
        } else {
          setToast("Invitation created. Copy the link to share it.");
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create invitation.");
    } finally {
      setActionBusy(false);
    }
  }

  async function copyInviteLink() {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setToast("Invite link copied.");
    } catch {
      setError("Unable to copy automatically. Select and copy the invitation link.");
    }
  }

  async function resendInvitation(invitation: SettingsInvitationRow) {
    setActionBusy(true);
    setError("");
    try {
      if (isPreview) {
        const renewed = { ...invitation, status: "PENDING" as const, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() };
        setInvitations((current) => current.map((item) => item.id === invitation.id ? renewed : item));
        if (invitation.status !== "PENDING") setInvitationTotal((count) => count + 1);
        setInviteLink(`${window.location.origin}/invite/preview-${invitation.id}-${Date.now()}`);
        setEmailDraft(invitation.email ?? "");
        setInviteRole(invitation.role);
        setModal("invite");
        setToast("A new invite link is ready to copy.");
      } else {
        const result = await readResponse<{ invitation: SettingsInvitationRow; inviteLink: string | null; delivery: "sent" | "not_configured" | "failed" }>(await fetch(`${basePath}/invitations/${encodeURIComponent(invitation.id)}/resend`, { method: "POST" }), "Unable to resend invitation.");
        setInvitations((current) => current.map((item) => item.id === invitation.id ? result.invitation : item));
        if (invitation.status !== "PENDING") setInvitationTotal((count) => count + 1);
        setInviteLink(result.inviteLink ?? "");
        if (result.delivery === "sent") setToast("Invitation resent.");
        else {
          setEmailDraft(invitation.email ?? "");
          setInviteRole(invitation.role);
          setModal("invite");
          setToast("A new invite link is ready to copy.");
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to resend invitation.");
    } finally {
      setActionBusy(false);
    }
  }

  async function revokeInvitation(invitation: SettingsInvitationRow) {
    setActionBusy(true);
    setError("");
    try {
      if (isPreview) setInvitations((current) => current.map((item) => item.id === invitation.id ? { ...item, status: "REVOKED" } : item));
      else await readResponse<{ revoked: boolean }>(await fetch(`${basePath}/invitations/${encodeURIComponent(invitation.id)}/revoke`, { method: "POST" }), "Unable to revoke invitation.");
      if (invitation.status === "PENDING") setInvitationTotal((count) => Math.max(0, count - 1));
      setToast("Invitation revoked.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to revoke invitation.");
    } finally {
      setActionBusy(false);
    }
  }

  async function saveRoleChange(change: PendingRoleChange) {
    setActionBusy(true);
    setError("");
    try {
      if (isPreview) {
        setMembers((current) => current.map((member) => member.id === change.member.id ? { ...member, role: change.role } : member));
      } else {
        await readResponse<{ member: SettingsMemberRow }>(await fetch(`${basePath}/members/${encodeURIComponent(change.member.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: change.role }) }), "Unable to update member role.");
        await reloadMembers();
      }
      setPendingRoleChange(null);
      setToast(`${change.member.name}'s role updated to ${roleLabel(change.role)}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update member role.");
    } finally {
      setActionBusy(false);
    }
  }

  async function removeMember() {
    if (!targetMember) return;
    setActionBusy(true);
    setError("");
    try {
      if (isPreview) {
        setMembers((current) => current.filter((member) => member.id !== targetMember.id));
        setMemberTotal((value) => Math.max(0, value - 1));
      } else {
        await readResponse<{ removedMemberId: string }>(await fetch(`${basePath}/members/${encodeURIComponent(targetMember.id)}`, { method: "DELETE" }), "Unable to remove member.");
        await reloadMembers();
      }
      setToast(`${targetMember.name} was removed from the workspace.`);
      setModal(null);
      setTargetMember(null);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to remove member.");
    } finally {
      setActionBusy(false);
    }
  }

  async function leaveWorkspace() {
    setActionBusy(true);
    setError("");
    try {
      if (isPreview) {
        setMembers((current) => current.filter((member) => member.userId !== data.viewer.userId));
      } else {
        await readResponse<{ removedMemberId: string; left: boolean }>(await fetch(`${basePath}/members/me`, { method: "DELETE" }), "Unable to leave workspace.");
        router.push("/workspaces");
        router.refresh();
      }
      setModal(null);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to leave workspace.");
    } finally {
      setActionBusy(false);
    }
  }

  async function transferOwnership(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transferTarget || confirmSlug !== data.workspace.slug) return;
    setActionBusy(true);
    setError("");
    try {
      const target = members.find((member) => member.id === transferTarget);
      if (!target) throw new Error("Choose an active workspace member.");
      if (isPreview) {
        setMembers((current) => current.map((member) => member.id === target.id ? { ...member, role: "OWNER" } : member.id === viewerMember?.id ? { ...member, role: "ADMIN" } : member));
        setData((current) => ({ ...current, workspace: { ...current.workspace, role: "ADMIN" } }));
      } else {
        await readResponse<{ previousOwnerId: string; newOwnerId: string }>(await fetch(`${basePath}/ownership`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ targetMemberId: target.id, confirmationSlug: confirmSlug }) }), "Unable to transfer workspace ownership.");
        router.refresh();
      }
      setToast(`Ownership transferred to ${target.name}.`);
      closeModal();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to transfer workspace ownership.");
    } finally {
      setActionBusy(false);
    }
  }

  async function loadOlder() {
    if (tab === "invitations") {
      if (!invitationNextCursor) return;
      setLoading(true);
      try { await reloadInvitations(invitationNextCursor); }
      catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to load more invitations."); }
      finally { setLoading(false); }
      return;
    }
    if (!nextCursor) return;
    setLoading(true);
    try { await reloadMembers(nextCursor); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to load more members."); }
    finally { setLoading(false); }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!menu) return;
    const count = menuRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']").length ?? 0;
    if (!count) return;
    if (event.key === "Escape") { event.preventDefault(); setMenu(null); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const next = (menu.index + direction + count) % count;
    setMenu({ ...menu, index: next });
    menuRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']")[next]?.focus();
  }

  function handleSearchChoose(selection: DashboardSearchSelection) {
    if (selection.repositoryId) setSidebarRepositoryId(selection.repositoryId);
  }

  const visibleInvitations = invitations.filter((invitation) => {
    const matchesStatus = invitationFilter === "ALL" || invitation.status === invitationFilter;
    const matchesQuery = !debouncedQuery || invitation.email?.toLowerCase().includes(debouncedQuery.toLowerCase()) === true;
    return matchesStatus && matchesQuery;
  });
  const memberColumns = [
    {
      key: "member",
      header: "Member",
      render: (member: SettingsMemberRow) => <div className="flex min-w-0 items-center gap-2"><span aria-hidden="true" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] leading-4 font-medium ${member.userId === data.viewer.userId ? "bg-[#E0E0FF] text-[#252969]" : "bg-settings-sidebar text-settings-ink"}`}>{initials(member.name)}</span><span className="min-w-0"><span className="block truncate text-[14px] leading-5 font-medium text-settings-ink">{member.name}{member.userId === data.viewer.userId ? " (You)" : ""}</span>{member.email ? <span className="block truncate text-[12px] leading-4 text-settings-muted">{member.email}</span> : null}</span></div>,
    },
    {
      key: "role",
      header: "Role",
      className: "w-[132px]",
      render: (member: SettingsMemberRow) => {
        const mayEditThisMember = canManageRoles && member.userId !== data.viewer.userId && member.role !== "OWNER" && (role !== "ADMIN" || member.role === "MEMBER");
        if (member.role === "OWNER") return <SettingsStatusBadge status="owner">Owner</SettingsStatusBadge>;
        if (!mayEditThisMember) return <span className="text-[13px] text-settings-ink">{roleLabel(member.role)}</span>;
        return <div className="relative inline-flex"><select aria-label={`Role for ${member.name}`} value={member.role} disabled={actionBusy} onChange={(event) => { const nextRole = event.target.value as MembersDirectoryRole; if (member.role === "ADMIN" && nextRole === "MEMBER") setPendingRoleChange({ member, role: nextRole }); else void saveRoleChange({ member, role: nextRole }); }} className="settings-field min-w-[104px] appearance-none rounded-md border border-settings-outline bg-settings-surface py-1 pl-2 pr-8 text-[13px] leading-[18px] text-settings-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-settings-focus disabled:opacity-50"><option value="MEMBER">Member</option><option value="ADMIN">Admin</option></select><ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-settings-muted" /></div>;
      },
    },
    { key: "activity", header: "Activity", className: "w-[150px] max-sm:hidden", render: (member: SettingsMemberRow) => <span className="tabular-nums text-[13px] text-settings-muted">{activityLabel(member)}</span> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      className: "w-12 text-right",
      render: (member: SettingsMemberRow) => {
        const mayRemove = canRemoveMembers && member.userId !== data.viewer.userId && member.role !== "OWNER" && (role !== "ADMIN" || member.role === "MEMBER");
        if (!mayRemove) return <span aria-hidden="true" className="text-settings-muted">—</span>;
        const isOpen = menu?.member.id === member.id;
        return <div className="relative inline-flex justify-end" onKeyDown={handleMenuKeyDown}>
          <button type="button" aria-label={`Actions for ${member.name}`} aria-haspopup="menu" aria-expanded={isOpen} onClick={(event) => { event.stopPropagation(); setMenu(isOpen ? null : { member, index: 0 }); }} className="settings-action inline-flex h-7 w-7 items-center justify-center rounded-md text-settings-muted hover:bg-settings-hover hover:text-settings-danger"><Ellipsis aria-hidden="true" className="h-4 w-4" /></button>
          {isOpen ? <div ref={menuRef} role="menu" aria-label={`Actions for ${member.name}`} className="absolute right-0 top-8 z-20 min-w-40 rounded-md border border-settings-outline bg-settings-surface p-1 shadow-lg"><button type="button" role="menuitem" tabIndex={menu.index === 0 ? 0 : -1} onClick={() => { setTargetMember(member); setModal("remove"); setMenu(null); }} className="flex w-full items-center rounded px-3 py-2 text-left text-[13px] text-settings-danger hover:bg-settings-hover">Remove member</button></div> : null}
        </div>;
      },
    },
  ];

  const invitationColumns = [
    { key: "email", header: "Invitee", render: (invitation: SettingsInvitationRow) => <span className="font-medium text-settings-ink">{invitation.email ?? "Invitee details hidden"}</span> },
    { key: "role", header: "Role", className: "w-28", render: (invitation: SettingsInvitationRow) => <span className="text-settings-ink">{roleLabel(invitation.role)}</span> },
    { key: "status", header: "Status", className: "w-32", render: (invitation: SettingsInvitationRow) => <SettingsStatusBadge status={invitation.status.toLowerCase() as "pending" | "expired" | "revoked"}>{invitation.status[0] + invitation.status.slice(1).toLowerCase()}</SettingsStatusBadge> },
    { key: "expiry", header: "Expires", className: "w-36 max-sm:hidden", render: (invitation: SettingsInvitationRow) => <span className="tabular-nums text-settings-muted">{expiryLabel(invitation)}</span> },
    { key: "actions", header: <span className="sr-only">Invitation actions</span>, className: "w-40 text-right", render: (invitation: SettingsInvitationRow) => canManageInvitations ? <span className="inline-flex items-center justify-end gap-3">{invitation.status !== "REVOKED" ? <button type="button" disabled={actionBusy} onClick={() => void resendInvitation(invitation)} className="text-[13px] font-medium text-settings-accent hover:underline disabled:opacity-50">Resend</button> : null}{invitation.status === "PENDING" ? <button type="button" disabled={actionBusy} onClick={() => void revokeInvitation(invitation)} className="text-[13px] font-medium text-settings-danger hover:underline disabled:opacity-50">Revoke</button> : null}</span> : <span className="text-settings-muted">—</span> },
  ];

  const canInviteAdmin = role === "OWNER";

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink">
      <DashboardSidebar
        user={{ name: data.viewer.name, email: data.viewer.email }}
        repositories={sidebarRepositories}
        selectedRepository={selectedSidebarRepository}
        workspaces={workspaceLinks}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(workspaceId)}`}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onCloseMobile={() => setMobileOpen(false)}
        onSelectRepository={(repository) => setSidebarRepositoryId(repository.id)}
        activeItem="settings"
        settingsActive
        settingsHref={previewHref}
        workspaceName={data.workspace.slug}
        workspaceId={isPreview ? undefined : workspaceId}
        isDemoWorkspace={false}
        evolutionLayout
      />
      <div className={collapsed ? "settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 lg:ml-16" : "settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 lg:ml-[240px]"}>
        <DashboardHeader
          user={{ name: data.viewer.name, email: data.viewer.email }}
          onOpenSearch={() => setShowSearch(true)}
          mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="settings-action inline-flex h-8 w-8 items-center justify-center rounded-xl border border-settings-outline bg-settings-surface text-settings-muted lg:hidden"><Menu aria-hidden="true" className="h-4 w-4" /></button>}
          workspaceName={data.workspace.slug}
          subBreadcrumb="Settings"
          pageTitle="Members"
          compact
          compactSearch
          showAccountControls={false}
        />
      <SettingsContentLayout previewHref={previewHref} active="members" workspaceId={isPreview ? undefined : workspaceId}>
        <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6">
          <section className="flex flex-col items-start justify-between gap-4 border-b border-settings-outline pb-4 sm:flex-row sm:items-center">
            <div className="flex flex-col gap-1"><h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">Members</h1><p className="text-[15px] leading-[22px] text-settings-muted">Manage workspace access, roles and pending invitations for {data.workspace.name}.</p></div>
            {canManageInvitations ? <button type="button" onClick={() => { setModal("invite"); setInviteRole(role === "ADMIN" ? "MEMBER" : "MEMBER"); setError(""); }} className="settings-primary inline-flex shrink-0 items-center gap-1 rounded-md bg-settings-accent px-4 py-2 text-[12px] leading-4 font-medium text-white hover:bg-settings-accent-hover"><UserRound aria-hidden="true" className="h-3.5 w-3.5" />Invite member</button> : null}
          </section>

          <div className="flex items-center justify-between gap-2"><p className="text-[13px] leading-[18px] text-settings-muted">Members only see repositories they personally have access to on GitHub.</p><a href={isPreview ? "/dashboard/settings/preview/github" : `/dashboard/settings/github?workspace=${encodeURIComponent(workspaceId)}`} className="shrink-0 text-[12px] leading-4 font-medium text-settings-accent hover:underline">GitHub settings</a></div>

          {role === "MEMBER" ? <p className="text-[13px] leading-[18px] text-settings-muted">Only owners and admins can change these settings.</p> : null}
          {error ? <SettingsBanner tone="amber" action={<button type="button" onClick={() => setError("")} aria-label="Dismiss error" className="rounded p-1"><X aria-hidden="true" className="h-4 w-4" /></button>}>{error}</SettingsBanner> : null}

          <section aria-label="Workspace directory" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
            <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center">
              <SettingsSegmentedControl label="Members and invitations" idPrefix={settingsTabsId} value={tab} options={memberOptions} onChange={setTab} />
              <div className="flex w-full items-center gap-2 sm:w-auto">
                <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-settings-outline bg-settings-surface px-2 sm:w-[208px] sm:flex-none"><Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-settings-muted" /><span className="sr-only">{role === "MEMBER" ? "Filter by name" : "Filter by name or email"}</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={role === "MEMBER" ? "Filter by name" : "Filter by name or email"} className="min-w-0 flex-1 bg-transparent text-[13px] leading-[18px] text-settings-ink placeholder:text-settings-muted focus:outline-none" /></label>
                {tab === "members" ? <select aria-label="Filter members by role" value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)} className="settings-field h-8 min-w-[104px] rounded-md border border-settings-outline bg-settings-surface px-2 text-[13px] leading-[18px] text-settings-ink"><option value="ALL">All roles</option><option value="OWNER">Owner</option><option value="ADMIN">Admin</option><option value="MEMBER">Member</option></select> : <select aria-label="Filter invitations by status" value={invitationFilter} onChange={(event) => setInvitationFilter(event.target.value)} className="settings-field h-8 min-w-[112px] rounded-md border border-settings-outline bg-settings-surface px-2 text-[13px] leading-[18px] text-settings-ink"><option value="ALL">All statuses</option><option value="PENDING">Pending</option><option value="EXPIRED">Expired</option><option value="REVOKED">Revoked</option></select>}
              </div>
            </div>

            {tab === "members" ? <div role="tabpanel" id={`${settingsTabsId}-members-panel`} aria-labelledby={`${settingsTabsId}-members-tab`}>
              {loading ? <div role="status" className="py-5 text-center text-[13px] text-settings-muted"><LoaderCircle aria-hidden="true" className="mr-2 inline h-4 w-4 animate-spin" />Loading members…</div> : <SettingsDataTable rows={members} columns={memberColumns} rowKey={(member) => member.id} emptyMessage="No members match your filters." footer={nextCursor ? <div className="flex items-center justify-center gap-2"><span>Showing {members.length} of {memberTotal}</span><button type="button" onClick={() => void loadOlder()} disabled={loading} className="font-medium text-settings-accent hover:underline disabled:opacity-50">Load older</button></div> : undefined} />}
            </div> : <div role="tabpanel" id={`${settingsTabsId}-invitations-panel`} aria-labelledby={`${settingsTabsId}-invitations-tab`} className="flex flex-col gap-3">
              {data.emailConfigured === false ? <SettingsBanner tone="amber">Email is not configured. Share the invite link manually.</SettingsBanner> : null}
              {loading ? <div role="status" className="py-5 text-center text-[13px] text-settings-muted"><LoaderCircle aria-hidden="true" className="mr-2 inline h-4 w-4 animate-spin" />Loading invitations…</div> : <SettingsDataTable rows={visibleInvitations} columns={invitationColumns} rowKey={(invitation) => invitation.id} emptyMessage="No invitations match this status." footer={invitationNextCursor ? <div className="flex items-center justify-center gap-2"><span>Showing {invitations.length} of {invitationListTotal}</span><button type="button" onClick={() => void loadOlder()} disabled={loading} className="font-medium text-settings-accent hover:underline disabled:opacity-50">Load older</button></div> : undefined} />}
              {role === "MEMBER" ? <p className="text-[12px] leading-4 text-settings-muted">Invitation email addresses are visible only to owners and admins.</p> : null}
            </div>}
          </section>

          <section className="flex flex-col gap-4 border-b border-settings-outline pb-6">
            <h2 className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">Roles</h2>
            <dl className="divide-y divide-settings-outline border-t border-settings-outline">
              <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-4"><dt className="text-[14px] leading-5 font-medium text-settings-ink">Owner</dt><dd className="text-[13px] leading-[18px] text-settings-muted">Complete workspace control, including ownership transfer, workspace settings and workspace deletion.</dd></div>
              <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-4"><dt className="text-[14px] leading-5 font-medium text-settings-ink">Admin</dt><dd className="text-[13px] leading-[18px] text-settings-muted">Manage members, invitations, connected GitHub repositories and workspace settings.</dd></div>
              <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-4"><dt className="text-[14px] leading-5 font-medium text-settings-ink">Member</dt><dd className="text-[13px] leading-[18px] text-settings-muted">Explore architecture, search code and run AI investigations across permitted repositories.</dd></div>
            </dl>
          </section>

          {role !== "OWNER" ? <section className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex flex-col gap-1"><h2 className="font-title text-[16px] leading-6 font-semibold text-settings-ink">Leave workspace</h2><p className="text-[13px] leading-[18px] text-settings-muted">You will lose access to this workspace. Your saved investigations remain in the workspace.</p></div>
            <button type="button" onClick={() => { setModal("leave"); setError(""); }} className="settings-action inline-flex shrink-0 items-center rounded-md border border-settings-outline bg-settings-surface px-4 py-2 text-[12px] leading-4 font-medium text-settings-danger hover:bg-settings-hover">Leave workspace</button>
          </section> : null}

          {canTransferOwnership ? <section className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex max-w-[512px] flex-col gap-1"><h2 className="font-title text-[16px] leading-6 font-semibold text-settings-ink">Transfer ownership</h2><p className="text-[13px] leading-[18px] text-settings-muted">Transfer workspace ownership to another active Admin or Member. Your role will change to Admin.</p></div>
            <button type="button" onClick={() => { setModal("transfer"); setError(""); }} className="settings-action inline-flex shrink-0 items-center gap-2 rounded-md border border-settings-outline bg-settings-surface px-4 py-2 text-[12px] leading-4 font-medium text-settings-ink hover:bg-settings-hover">Transfer ownership…</button>
          </section> : null}
        </div>
      </SettingsContentLayout>
      </div>
      <DashboardSearchDialog
        open={showSearch}
        onClose={() => setShowSearch(false)}
        onChoose={handleSearchChoose}
        repositoryResults={repositories}
        investigationResults={[]}
        symbolResults={[]}
        settingsHref={`/dashboard/settings?workspace=${encodeURIComponent(workspaceId)}`}
      />

      <SettingsActionModal open={modal === "invite"} title="Invite member" onClose={closeModal} footer={<><button type="button" disabled={actionBusy} onClick={closeModal} className="settings-action rounded-md border border-settings-outline px-4 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-hover">Cancel</button>{inviteLink ? <button type="button" onClick={() => void copyInviteLink()} className="settings-action inline-flex items-center gap-1 rounded-md border border-settings-outline bg-settings-surface px-4 py-1 text-[12px] leading-4 font-medium text-settings-ink hover:bg-settings-hover"><Copy aria-hidden="true" className="h-3.5 w-3.5" />Copy invite link</button> : <button form="invite-member-form" type="submit" disabled={actionBusy} className="settings-primary rounded-md bg-settings-accent px-4 py-1 text-[12px] leading-4 font-medium text-white hover:bg-settings-accent-hover disabled:opacity-45">{actionBusy ? "Sending…" : "Send invite"}</button>}</>}>
        <form id="invite-member-form" onSubmit={(event) => { void createInvitation(event); }} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1"><label htmlFor="invite-email" className="text-[13px] leading-[18px] font-medium text-settings-ink">Email address</label><input id="invite-email" type="email" required autoComplete="email" value={emailDraft} onChange={(event) => setEmailDraft(event.target.value)} disabled={actionBusy || Boolean(inviteLink)} placeholder="name@example.com" className="settings-field min-h-9 rounded-md border border-settings-outline bg-settings-surface px-2 text-[13px] leading-[18px] text-settings-ink" /></div>
          <fieldset disabled={actionBusy || Boolean(inviteLink)}><legend className="mb-2 text-[13px] leading-[18px] font-medium text-settings-ink">Role</legend><div className="flex flex-col gap-2"><label className={`flex cursor-pointer items-start gap-2 rounded-md border border-settings-outline p-2 ${inviteRole === "MEMBER" ? "bg-settings-hover" : "bg-settings-surface"}`}><input type="radio" name="invite-role" value="MEMBER" checked={inviteRole === "MEMBER"} onChange={() => setInviteRole("MEMBER")} className="mt-1 accent-settings-accent" /><span><span className="block text-[13px] leading-[18px] font-medium text-settings-ink">Member</span><span className="block text-[12px] leading-4 text-settings-muted">Explore architecture, search code and run AI investigations across permitted repositories.</span></span></label>{canInviteAdmin ? <label className={`flex cursor-pointer items-start gap-2 rounded-md border border-settings-outline p-2 ${inviteRole === "ADMIN" ? "bg-settings-hover" : "bg-settings-surface"}`}><input type="radio" name="invite-role" value="ADMIN" checked={inviteRole === "ADMIN"} onChange={() => setInviteRole("ADMIN")} className="mt-1 accent-settings-accent" /><span><span className="block text-[13px] leading-[18px] font-medium text-settings-ink">Admin</span><span className="block text-[12px] leading-4 text-settings-muted">Manage members, invitations, connected GitHub repositories and workspace settings.</span></span></label> : null}</div></fieldset>
          <p className="text-[13px] leading-[18px] text-settings-muted">They will only see repositories they can read on GitHub.</p>
          {data.emailConfigured === false ? <SettingsBanner tone="amber">Email is not configured. Share the invite link manually.</SettingsBanner> : null}
          {inviteLink ? <div className="rounded-md border border-settings-outline bg-settings-sidebar p-3"><p className="mb-1 text-[12px] leading-4 font-medium text-settings-ink">Invitation link</p><p className="break-all font-rt-mono text-[12px] leading-4 text-settings-muted">{inviteLink}</p><p className="mt-2 text-[12px] leading-4 text-settings-muted">This link is shown once. Copy it before closing.</p></div> : null}
          {error ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{error}</p> : null}
        </form>
      </SettingsActionModal>

      <SettingsActionModal open={Boolean(pendingRoleChange)} title="Change admin role?" onClose={() => { if (!actionBusy) setPendingRoleChange(null); }} footer={<><button type="button" disabled={actionBusy} onClick={() => setPendingRoleChange(null)} className="settings-action rounded-md border border-settings-outline px-4 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-hover">Cancel</button><button type="button" disabled={actionBusy || !pendingRoleChange} onClick={() => pendingRoleChange && void saveRoleChange(pendingRoleChange)} className="settings-primary rounded-md bg-settings-accent px-4 py-1 text-[12px] leading-4 font-medium text-white disabled:opacity-45">{actionBusy ? "Saving…" : "Change role"}</button></>}>
        {pendingRoleChange ? <p className="text-[13px] leading-[18px] text-settings-muted">{pendingRoleChange.member.name} will lose Admin access and become a Member. Their saved investigations remain in this workspace.</p> : null}{error ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{error}</p> : null}
      </SettingsActionModal>

      <SettingsActionModal open={modal === "remove"} title={`Remove ${targetMember?.name ?? "member"}?`} onClose={closeModal} footer={<><button type="button" disabled={actionBusy} onClick={closeModal} className="settings-action rounded-md border border-settings-outline px-4 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-hover">Cancel</button><button type="button" disabled={actionBusy || !targetMember} onClick={() => void removeMember()} className="settings-danger-solid rounded-md border px-4 py-1 text-[12px] leading-4 font-medium text-white disabled:opacity-45">{actionBusy ? "Removing…" : "Remove"}</button></>}>
        <p className="text-[13px] leading-[18px] text-settings-muted">They will lose access to this workspace. Their saved investigations stay in the workspace and are attributed to “Former member.” They can be invited again.</p>{error ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{error}</p> : null}
      </SettingsActionModal>

      <SettingsActionModal open={modal === "leave"} title="Leave this workspace?" onClose={closeModal} footer={<><button type="button" disabled={actionBusy} onClick={closeModal} className="settings-action rounded-md border border-settings-outline px-4 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-hover">Cancel</button><button type="button" disabled={actionBusy} onClick={() => void leaveWorkspace()} className="settings-danger-solid rounded-md border px-4 py-1 text-[12px] leading-4 font-medium text-white disabled:opacity-45">{actionBusy ? "Leaving…" : "Leave workspace"}</button></>}>
        <p className="text-[13px] leading-[18px] text-settings-muted">You will lose access to {data.workspace.name}. Your saved investigations remain in the workspace and are attributed to “Former member.”</p>{error ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{error}</p> : null}
      </SettingsActionModal>

      <SettingsActionModal open={modal === "transfer"} title="Transfer ownership" onClose={closeModal} footer={<><button type="button" disabled={actionBusy} onClick={closeModal} className="settings-action rounded-md border border-settings-outline px-4 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-hover">Cancel</button><button form="transfer-ownership-form" type="submit" disabled={actionBusy || !transferTarget || confirmSlug !== data.workspace.slug} className="settings-danger-solid rounded-md border px-4 py-1 text-[12px] leading-4 font-medium text-white disabled:opacity-45">{actionBusy ? "Transferring…" : "Transfer ownership"}</button></>}>
        <form id="transfer-ownership-form" onSubmit={(event) => { void transferOwnership(event); }} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1"><label htmlFor="transfer-target" className="text-[13px] leading-[18px] font-medium text-settings-ink">New owner</label><select id="transfer-target" required value={transferTarget} onChange={(event) => setTransferTarget(event.target.value)} className="settings-field min-h-9 rounded-md border border-settings-outline bg-settings-surface px-2 text-[13px] leading-[18px] text-settings-ink"><option value="">Choose an active member</option>{members.filter((member) => member.userId !== data.viewer.userId && member.role !== "OWNER").map((member) => <option key={member.id} value={member.id}>{member.name} ({roleLabel(member.role)})</option>)}</select></div>
          <p className="text-[13px] leading-[18px] text-settings-muted">You will become an Admin. This cannot be undone by you.</p>
          <div className="flex flex-col gap-1"><label htmlFor="confirm-workspace-slug" className="text-[12px] leading-4 font-medium text-settings-ink">Type <span className="font-rt-mono">{data.workspace.slug}</span> to confirm</label><input id="confirm-workspace-slug" autoComplete="off" value={confirmSlug} onChange={(event) => setConfirmSlug(event.target.value)} className="settings-field min-h-9 rounded-md border border-settings-outline bg-settings-surface px-2 font-rt-mono text-[12px] leading-4 text-settings-ink" /></div>
          {error ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{error}</p> : null}
        </form>
      </SettingsActionModal>

      <SettingsToast message={toast} onDismiss={dismissToast} duration={tab === "invitations" && toast?.includes("resent") ? 3_000 : 4_000} />
    </div>
  );
}
