"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { WorkspaceRole } from "@/generated/prisma/enums";
import { can } from "@/lib/settings/permissions";

export interface SerializedWorkspace {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
  memberCount: number;
  repositoryCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedMember {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  createdAt: string;
  user: {
    id: string;
    name: string | null;
    email: string | null;
    avatarUrl: string | null;
  };
}

interface WorkspaceDetailClientProps {
  currentUserId: string;
  initialWorkspace: SerializedWorkspace;
  initialMembers: SerializedMember[];
}

export function WorkspaceDetailClient({
  currentUserId,
  initialWorkspace,
  initialMembers,
}: WorkspaceDetailClientProps) {
  const router = useRouter();
  const [workspace, setWorkspace] =
    useState<SerializedWorkspace>(initialWorkspace);
  const [members, setMembers] = useState<SerializedMember[]>(initialMembers);

  const [name, setName] = useState(initialWorkspace.name);
  const [slug, setSlug] = useState(initialWorkspace.slug);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("MEMBER");
  const [isAddingMember, setIsAddingMember] = useState(false);

  const [transferTargetId, setTransferTargetId] = useState("");
  const [demoteTo, setDemoteTo] = useState<"ADMIN" | "MEMBER">("ADMIN");
  const [isTransferring, setIsTransferring] = useState(false);

  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  const [pendingMemberId, setPendingMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const canManageWorkspace = can(workspace.role, "EDIT_SETTINGS");
  const canInviteMembers = can(workspace.role, "MANAGE_INVITATIONS");
  const canChangeMemberRoles = can(workspace.role, "MANAGE_MEMBER_ROLES");
  const canRemoveMembers = can(workspace.role, "REMOVE_MEMBERS");
  const isOwner = can(workspace.role, "TRANSFER_OWNERSHIP");

  const transferableMembers = members.filter(
    (m) => m.userId !== currentUserId && m.role !== "OWNER",
  );

  async function handleUpdateSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setIsSavingSettings(true);

    try {
      const response = await fetch(`/api/workspaces/${workspace.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          slug: slug.trim().toLowerCase(),
        }),
      });

      const payload = (await response.json()) as {
        workspace?: SerializedWorkspace;
        error?: { message?: string };
      };

      if (!response.ok || !payload.workspace) {
        setError(payload.error?.message ?? "Failed to update workspace.");
        return;
      }

      setWorkspace(payload.workspace);
      setName(payload.workspace.name);
      setSlug(payload.workspace.slug);
      setSuccess("Workspace settings updated.");
      router.refresh();
    } catch {
      setError("Network error while updating workspace.");
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function handleAddMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setIsAddingMember(true);

    try {
      const response = await fetch(`/api/workspaces/${workspace.id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim().toLowerCase(),
          role: inviteRole,
        }),
      });

      const payload = (await response.json()) as {
        member?: SerializedMember;
        error?: { message?: string };
      };

      if (!response.ok || !payload.member) {
        setError(payload.error?.message ?? "Failed to add member.");
        return;
      }

      setMembers((prev) => [...prev, payload.member!]);
      setWorkspace((prev) => ({
        ...prev,
        memberCount: prev.memberCount + 1,
      }));
      setInviteEmail("");
      setInviteRole("MEMBER");
      setSuccess(`Added ${payload.member.user.email ?? payload.member.user.name ?? "member"} to the workspace.`);
      router.refresh();
    } catch {
      setError("Network error while adding member.");
    } finally {
      setIsAddingMember(false);
    }
  }

  async function handleRoleChange(memberId: string, nextRole: WorkspaceRole) {
    setError(null);
    setSuccess(null);
    setPendingMemberId(memberId);

    try {
      const response = await fetch(
        `/api/workspaces/${workspace.id}/members/${memberId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: nextRole }),
        },
      );

      const payload = (await response.json()) as {
        member?: SerializedMember;
        error?: { message?: string };
      };

      if (!response.ok || !payload.member) {
        setError(payload.error?.message ?? "Failed to update member role.");
        return;
      }

      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? payload.member! : m)),
      );
      setSuccess("Member role updated.");
      router.refresh();
    } catch {
      setError("Network error while updating member role.");
    } finally {
      setPendingMemberId(null);
    }
  }

  async function handleRemoveMember(member: SerializedMember) {
    if (!window.confirm(`Remove ${member.user.name ?? member.user.email ?? "this member"} from the workspace?`)) return;
    setError(null);
    setSuccess(null);
    setPendingMemberId(member.id);

    try {
      const response = await fetch(
        `/api/workspaces/${workspace.id}/members/${member.id}`,
        { method: "DELETE" },
      );

      const payload = (await response.json()) as {
        removedMemberId?: string;
        error?: { message?: string };
      };

      if (!response.ok) {
        setError(payload.error?.message ?? "Failed to remove member.");
        return;
      }

      if (member.userId === currentUserId) {
        router.push("/workspaces");
        router.refresh();
        return;
      }

      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      setWorkspace((prev) => ({
        ...prev,
        memberCount: Math.max(0, prev.memberCount - 1),
      }));
      setSuccess(`Removed ${member.user.email ?? member.user.name ?? "member"} from the workspace.`);
      router.refresh();
    } catch {
      setError("Network error while removing member.");
    } finally {
      setPendingMemberId(null);
    }
  }

  async function handleLeaveWorkspace() {
    if (!window.confirm("Leave this workspace? Your saved investigations will remain in the workspace.")) return;
    setError(null);
    setSuccess(null);
    setPendingMemberId("leave");
    try {
      const response = await fetch(`/api/workspaces/${workspace.id}/members/me`, { method: "DELETE" });
      const payload = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(payload.error?.message ?? "Failed to leave workspace.");
        return;
      }
      router.push("/workspaces");
      router.refresh();
    } catch {
      setError("Network error while leaving workspace.");
    } finally {
      setPendingMemberId(null);
    }
  }

  async function handleTransferOwnership(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transferTargetId) {
      setError("Select a member to transfer ownership to.");
      return;
    }

    setError(null);
    setSuccess(null);
    setIsTransferring(true);

    try {
      const response = await fetch(
        `/api/workspaces/${workspace.id}/ownership`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targetMemberId: transferTargetId,
            demoteCurrentOwnerTo: demoteTo,
          }),
        },
      );

      const payload = (await response.json()) as {
        previousOwnerId?: string;
        newOwnerId?: string;
        error?: { message?: string };
      };

      if (!response.ok) {
        setError(payload.error?.message ?? "Failed to transfer ownership.");
        return;
      }

      setMembers((prev) =>
        prev.map((m) => {
          if (m.id === transferTargetId) return { ...m, role: "OWNER" };
          if (m.userId === currentUserId) return { ...m, role: demoteTo };
          return m;
        }),
      );
      setWorkspace((prev) => ({ ...prev, role: demoteTo }));
      setTransferTargetId("");
      setSuccess("Workspace ownership transferred.");
      router.refresh();
    } catch {
      setError("Network error while transferring ownership.");
    } finally {
      setIsTransferring(false);
    }
  }

  async function handleDeleteWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (deleteConfirmName !== workspace.name) {
      setError(`Type "${workspace.name}" to confirm workspace deletion.`);
      return;
    }

    setError(null);
    setSuccess(null);
    setIsDeleting(true);

    try {
      const response = await fetch(`/api/workspaces/${workspace.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: workspace.name }),
      });

      const payload = (await response.json()) as {
        deletedId?: string;
        error?: { message?: string };
      };

      if (!response.ok) {
        setError(payload.error?.message ?? "Failed to delete workspace.");
        return;
      }

      router.push("/workspaces");
      router.refresh();
    } catch {
      setError("Network error while deleting workspace.");
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div className="space-y-8">
      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          {error}
        </div>
      ) : null}

      {success ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
        >
          {success}
        </div>
      ) : null}

      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
              Workspace Settings
            </h2>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {workspace.memberCount}{" "}
              {workspace.memberCount === 1 ? "member" : "members"} ·{" "}
              {workspace.repositoryCount}{" "}
              {workspace.repositoryCount === 1 ? "repository" : "repositories"}
            </p>
          </div>
          <span className="rounded-full border border-zinc-200 bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            Your role: {workspace.role}
          </span>
        </div>

        <form
          onSubmit={handleUpdateSettings}
          className="mt-5 grid gap-4 sm:grid-cols-2"
        >
          <div>
            <label
              htmlFor="detail-workspace-name"
              className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              Workspace name
            </label>
            <input
              id="detail-workspace-name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={!canManageWorkspace || isSavingSettings}
              className="mt-1.5 block w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/15 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </div>

          <div>
            <label
              htmlFor="detail-workspace-slug"
              className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              Workspace slug
            </label>
            <input
              id="detail-workspace-slug"
              type="text"
              required
              minLength={2}
              maxLength={64}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              disabled={!canManageWorkspace || isSavingSettings}
              className="mt-1.5 block w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2 font-mono text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/15 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </div>

          {canManageWorkspace ? (
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={isSavingSettings}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {isSavingSettings ? "Saving..." : "Save changes"}
              </button>
            </div>
          ) : null}
        </form>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
          Members
        </h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Manage workspace access and role permissions.
        </p>

        {canInviteMembers ? (
          <form
            onSubmit={handleAddMember}
            className="mt-5 flex flex-col gap-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <label
                htmlFor="invite-email"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Registered user email
              </label>
              <input
                id="invite-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                disabled={isAddingMember}
                placeholder="teammate@example.com"
                className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>

            <div>
              <label
                htmlFor="invite-role"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Role
              </label>
              <select
                id="invite-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                disabled={isAddingMember}
                className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="MEMBER">MEMBER</option>
                {isOwner ? <option value="ADMIN">ADMIN</option> : null}
                {isOwner ? <option value="OWNER">OWNER</option> : null}
              </select>
            </div>

            <button
              type="submit"
              disabled={isAddingMember}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {isAddingMember ? "Adding..." : "Add member"}
            </button>
          </form>
        ) : null}

        <ul className="mt-5 divide-y divide-zinc-200 dark:divide-zinc-800">
          {members.map((member) => {
            const isSelf = member.userId === currentUserId;
            const isPending = pendingMemberId === member.id;
            const canEditRole =
              canChangeMemberRoles && !isSelf && (isOwner || member.role === "MEMBER");
            const canRemove =
              canRemoveMembers && !isSelf && (isOwner || member.role === "MEMBER");

            return (
              <li
                key={member.id}
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {member.user.name ?? member.user.email ?? "Workspace member"}
                    {isSelf ? (
                      <span className="ml-2 text-xs text-zinc-500">(you)</span>
                    ) : null}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {member.user.email ?? "Email hidden from members"}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {canEditRole ? (
                    <select
                      aria-label={`Role for ${member.user.name ?? member.user.email ?? "workspace member"}`}
                      value={member.role}
                      disabled={isPending}
                      onChange={(e) =>
                        void handleRoleChange(
                          member.id,
                          e.target.value as WorkspaceRole,
                        )
                      }
                      className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="MEMBER">MEMBER</option>
                      <option value="ADMIN">ADMIN</option>
                      {isOwner || member.role === "OWNER" ? (
                        <option value="OWNER">OWNER</option>
                      ) : null}
                    </select>
                  ) : (
                    <span className="rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-0.5 text-xs font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {member.role}
                    </span>
                  )}

                  {canRemove ? (
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => void handleRemoveMember(member)}
                      className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                    >
                      {isSelf ? "Leave" : "Remove"}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        {!isOwner ? (
          <div className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <button
              type="button"
              disabled={pendingMemberId !== null}
              onClick={() => void handleLeaveWorkspace()}
              className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-300"
            >
              {pendingMemberId === "leave" ? "Leaving…" : "Leave workspace"}
            </button>
          </div>
        ) : null}
      </section>

      {isOwner ? (
        <div className="grid gap-6 sm:grid-cols-2">
          <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
              Transfer Ownership
            </h2>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              Atomically promote another member to OWNER and update your role.
            </p>

            {transferableMembers.length === 0 ? (
              <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
                Add another member first before transferring ownership.
              </p>
            ) : (
              <form
                onSubmit={handleTransferOwnership}
                className="mt-4 space-y-3"
              >
                <div>
                  <label
                    htmlFor="transfer-target"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    New owner
                  </label>
                  <select
                    id="transfer-target"
                    value={transferTargetId}
                    onChange={(e) => setTransferTargetId(e.target.value)}
                    disabled={isTransferring}
                    className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    <option value="">Select a member...</option>
                    {transferableMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.user.name ?? m.user.email} ({m.role})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="demote-to"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Your new role
                  </label>
                  <select
                    id="demote-to"
                    value={demoteTo}
                    onChange={(e) =>
                      setDemoteTo(e.target.value as "ADMIN" | "MEMBER")
                    }
                    disabled={isTransferring}
                    className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    <option value="ADMIN">ADMIN</option>
                    <option value="MEMBER">MEMBER</option>
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={isTransferring || !transferTargetId}
                  className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                >
                  {isTransferring ? "Transferring..." : "Transfer ownership"}
                </button>
              </form>
            )}
          </section>

          <section className="rounded-2xl border border-red-200 bg-white p-6 shadow-sm dark:border-red-900/50 dark:bg-zinc-900">
            <h2 className="text-base font-semibold text-red-700 dark:text-red-400">
              Delete Workspace
            </h2>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              Permanently deletes this workspace and its associated data. Type{" "}
              <code className="font-mono">{workspace.name}</code> to confirm.
            </p>

            <form onSubmit={handleDeleteWorkspace} className="mt-4 space-y-3">
              <input
                type="text"
                aria-label="Confirm workspace name"
                value={deleteConfirmName}
                onChange={(e) => setDeleteConfirmName(e.target.value)}
                disabled={isDeleting}
                placeholder={workspace.name}
                className="block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <button
                type="submit"
                disabled={isDeleting || deleteConfirmName !== workspace.name}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isDeleting ? "Deleting..." : "Delete workspace"}
              </button>
            </form>
          </section>
        </div>
      ) : null}
    </div>
  );
}
