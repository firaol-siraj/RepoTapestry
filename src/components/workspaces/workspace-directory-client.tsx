"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, ArrowRight, Check, LoaderCircle } from "lucide-react";
import { signOut } from "@/lib/auth-client";
import { RepoTapestryLogo } from "@/components/landing/logo";
import { slugifyWorkspaceName } from "@/lib/validation/workspace";
import { settingsWorkspaceSlugSchema } from "@/lib/validation/workspace-settings";
import {
  formatInvitationExpiry,
  formatWorkspaceRelativeTime,
  pluralWorkspaceCount,
  workspaceInitial,
  workspaceRoleBadgeClass,
} from "@/lib/workspaces/directory-view";
import type { WorkspaceDirectoryData, WorkspaceDirectoryRow } from "@/lib/services/workspace-directory-service";

interface WorkspaceDirectoryClientProps {
  data: WorkspaceDirectoryData;
  publicHost: string;
  activeWorkspaceId: string | null;
  previewOnly?: boolean;
}

type SlugAvailability = { kind: "idle" | "invalid" | "checking" | "available" | "taken"; message?: string; suggestion?: string };

function userInitial(name: string): string {
  return workspaceInitial(name);
}

function RoleBadge({ role }: { role: WorkspaceDirectoryRow["role"] }) {
  const text = role === "OWNER" ? "Owner" : role === "ADMIN" ? "Admin" : "Member";
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium ${workspaceRoleBadgeClass(role)}`}>{text}</span>;
}

export function WorkspaceDirectoryClient({ data, publicHost, activeWorkspaceId, previewOnly = false }: WorkspaceDirectoryClientProps) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(data.mode === "first-run" || (data.workspaces.length === 0 && data.invitations.length > 0));
  const [menuOpen, setMenuOpen] = useState(false);
  const [busyInvitation, setBusyInvitation] = useState<string | null>(null);
  const [busyWorkspace, setBusyWorkspace] = useState<string | null>(null);
  const [signOutPending, setSignOutPending] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const signOutInFlight = useRef(false);
  const [invitationError, setInvitationError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  async function acceptInvitation(invitationId: string) {
    if (previewOnly) return;
    setBusyInvitation(invitationId);
    setInvitationError(null);
    try {
      const response = await fetch("/api/invitations/accept-by-id", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invitationId }),
      });
      const payload = await response.json().catch(() => null) as { workspaceId?: string; error?: { message?: string } } | null;
      if (!response.ok || !payload?.workspaceId) {
        setInvitationError(payload?.error?.message ?? "This invitation is no longer available");
        router.refresh();
        setBusyInvitation(null);
        return;
      }
      const destination = `/dashboard?workspace=${encodeURIComponent(payload.workspaceId)}`;
      router.replace(destination);
      router.refresh();
    } catch {
      setInvitationError("We couldn't accept that invitation. Refresh and try again.");
      setBusyInvitation(null);
    }
  }

  async function openWorkspace(workspaceId: string) {
    if (previewOnly) return;
    setBusyWorkspace(workspaceId);
    setOpenError(null);
    try {
      const response = await fetch("/api/workspaces/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      const payload = await response.json().catch(() => null) as { redirectTo?: string; error?: { message?: string } } | null;
      if (!response.ok || !payload?.redirectTo) {
        setOpenError(payload?.error?.message ?? "Workspace not found.");
        setBusyWorkspace(null);
        return;
      }
      router.replace(payload.redirectTo);
      router.refresh();
    } catch {
      setOpenError("We couldn't open that workspace. Try again.");
      setBusyWorkspace(null);
    }
  }

  async function handleSignOut() {
    if (previewOnly || signOutInFlight.current) return;
    signOutInFlight.current = true;
    setSignOutPending(true);
    setSignOutError(null);
    try {
      await signOut();
      setMenuOpen(false);
      router.replace("/sign-in");
      router.refresh();
    } catch {
      setSignOutError("Sign out could not be confirmed. Please try again.");
      setMenuOpen(true);
    } finally {
      signOutInFlight.current = false;
      setSignOutPending(false);
    }
  }

  useEffect(() => {
    if (!menuOpen) return;
    function closeOnOutside(event: PointerEvent) {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  const isFirstRun = data.mode === "first-run";
  const hasWorkspaces = data.workspaces.length > 0;
  const inviteOnly = !hasWorkspaces && data.invitations.length > 0;
  const closeMobileCreate = useCallback(() => {
    setCreateOpen(false);
    triggerRef.current?.focus();
  }, []);

  return (
    <div className="min-h-screen bg-[#f7f7fa] text-[#14131f]">
      <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between border-b border-[#e5e3ee] bg-white px-4 sm:px-6">
        <RepoTapestryLogo href="/workspaces" variant="light" hideWordmarkOnMobile />
        <div className="relative" ref={menuRef}>
          <button
            ref={menuButtonRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`${data.viewer.name} account menu`}
            onClick={() => setMenuOpen((open) => !open)}
            className="flex min-h-11 items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca]"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#e0e0ff] font-label text-[11px] leading-4 font-semibold text-[#252969]" aria-hidden="true">{userInitial(data.viewer.name)}</span>
            <span className="hidden max-w-40 truncate text-[13px] leading-5 text-[#5d5c70] sm:inline">{data.viewer.name}</span>
            <ChevronDown aria-hidden="true" className={`hidden h-4 w-4 text-[#7b7a8c] transition-transform sm:block ${menuOpen ? "rotate-180" : ""}`} />
          </button>
          {menuOpen ? <div role="menu" className="absolute right-0 top-[calc(100%+4px)] z-40 w-56 rounded-xl border border-[#e5e3ee] bg-white p-1 shadow-[0_12px_32px_-8px_rgba(27,27,36,0.12)]">
            <Link role="menuitem" href="/dashboard/settings/profile" onClick={() => setMenuOpen(false)} className="flex min-h-11 items-center rounded-lg px-3 text-[13px] leading-5 text-[#454555] hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca]">Profile &amp; preferences</Link>
            <Link role="menuitem" href="/dashboard/settings/security" onClick={() => setMenuOpen(false)} className="flex min-h-11 items-center rounded-lg px-3 text-[13px] leading-5 text-[#454555] hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca]">Security</Link>
            <div className="my-1 border-t border-[#e5e3ee]" />
            {signOutError ? <p role="alert" className="px-3 py-2 text-[12px] leading-4 text-[#b42318]">{signOutError}</p> : null}
            <button role="menuitem" type="button" disabled={signOutPending} onClick={() => void handleSignOut()} className="flex min-h-11 w-full items-center rounded-lg px-3 text-left text-[13px] leading-5 text-[#454555] hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] disabled:cursor-wait disabled:opacity-60">{signOutPending ? "Signing out…" : "Sign out"}</button>
          </div> : null}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-4 py-8">
        {isFirstRun ? (
          <>
            <section className="flex flex-col gap-1">
              <p className="font-label text-[12px] leading-4 font-semibold tracking-[1.2px] text-[#5d5c70]">GET STARTED</p>
              <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px]">Create your first workspace</h1>
              <p className="max-w-[620px] text-[15px] leading-[22px] text-[#5d5c70]">A workspace holds your repositories, team members and investigations.</p>
            </section>
            <WorkspaceCreateForm publicHost={publicHost} onCancel={() => undefined} showCancel={false} previewOnly={previewOnly} />
            <div className="rounded-md border border-dashed border-[#e5e3ee] bg-white px-4 py-6 text-center text-[13px] leading-[18px] text-[#5d5c70]">
              Were you invited to a workspace? Open the invitation link from your email to join it.
            </div>
          </>
        ) : (
          <>
            <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px]">Workspaces</h1>
                <p className="text-[15px] leading-[22px] text-[#5d5c70]">Switch between workspaces, create a new one, or accept an invitation.</p>
              </div>
              {hasWorkspaces ? <button ref={triggerRef} type="button" aria-expanded={createOpen} onClick={() => setCreateOpen((open) => !open)} className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md border border-[#c6c5d8] bg-white px-4 text-[13px] leading-5 font-medium text-[#14131f] transition-colors hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca]">{createOpen ? "Cancel" : "+ New workspace"}</button> : null}
            </section>

            {data.invitations.length > 0 ? <section aria-labelledby="workspace-invitations-heading" className="flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <h2 id="workspace-invitations-heading" className="font-headline text-[16px] leading-6 font-semibold">Invitations</h2>
                <span className="rounded-full border border-[#fde68a] bg-[#fffbeb] px-2 py-0.5 font-label text-[11px] leading-4 font-medium text-[#92400e]" aria-label={`${data.invitations.length} pending invitations`}>{data.invitations.length}</span>
              </div>
              <div className="overflow-hidden rounded-xl border border-[#e5e3ee] bg-white">
                {data.invitations.map((invitation) => <div key={invitation.id} className="flex flex-col gap-3 border-b border-[#e5e3ee] px-4 py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1b1b24] font-headline text-[15px] leading-6 font-semibold text-[#f2effc]" aria-hidden="true">{invitation.workspaceInitial}</span>
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="truncate text-[14px] leading-5 font-medium">{invitation.workspaceName}</span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-[12px] leading-[18px] text-[#5d5c70]">Invited by {invitation.inviterName} as {invitation.role === "ADMIN" ? "Admin" : invitation.role === "OWNER" ? "Owner" : "Member"}</span>
                        <span className="font-rt-mono text-[11px] leading-4 text-[#5d5c70]">{formatInvitationExpiry(invitation.expiresAt, Date.parse(data.renderedAt))}</span>
                      </span>
                    </div>
                  </div>
                  <button type="button" disabled={busyInvitation !== null} onClick={() => void acceptInvitation(invitation.id)} className="min-h-11 shrink-0 rounded-md bg-[#2a2fc9] px-4 text-[13px] leading-5 font-medium text-white transition-colors hover:bg-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-60">{busyInvitation === invitation.id ? "Accepting…" : "Accept invitation"}</button>
                </div>)}
              </div>
              {invitationError ? <p role="alert" aria-live="polite" className="text-[13px] leading-5 text-[#ba1a1a]">{invitationError}</p> : null}
            </section> : null}

            {inviteOnly ? (
              <WorkspaceCreateForm publicHost={publicHost} onCancel={() => undefined} showCancel={false} title="Create a workspace" previewOnly={previewOnly} />
            ) : null}

            {hasWorkspaces ? <>
              {createOpen ? <>
                <div className="hidden md:block">
                  <WorkspaceCreateForm publicHost={publicHost} onCancel={() => setCreateOpen(false)} showCancel previewOnly={previewOnly} />
                </div>
                <MobileCreateSheet open onClose={closeMobileCreate}>
                  <WorkspaceCreateForm publicHost={publicHost} onCancel={closeMobileCreate} showCancel previewOnly={previewOnly} />
                </MobileCreateSheet>
              </> : null}

              <section aria-labelledby="your-workspaces-heading" className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 id="your-workspaces-heading" className="font-headline text-[16px] leading-6 font-semibold">Your workspaces</h2>
                  <span className="font-rt-mono text-[11px] leading-4 tabular-nums text-[#5d5c70]">{pluralWorkspaceCount(data.workspaces.length, "workspace")}</span>
                </div>
                <div className="overflow-hidden rounded-xl border border-[#e5e3ee] bg-white">
                  {data.workspaces.map((workspace) => {
                    const info = [
                      workspace.repositoryCount === null ? null : pluralWorkspaceCount(workspace.repositoryCount, "repository", "repositories"),
                      pluralWorkspaceCount(workspace.memberCount, "member"),
                      workspace.lastActiveAt ? `Active ${formatWorkspaceRelativeTime(workspace.lastActiveAt, Date.parse(data.renderedAt))}` : null,
                    ].filter(Boolean).join(" · ");
                    const lastUsed = (data.lastUsedWorkspaceId ?? activeWorkspaceId) === workspace.id;
                    return <button key={workspace.id} type="button" disabled={busyWorkspace !== null} onClick={() => void openWorkspace(workspace.id)} className={`group flex min-h-[76px] w-full items-center justify-between gap-3 border-b border-[#e5e3ee] px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-[rgba(245,242,255,0.5)] focus-visible:relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2226ca] disabled:cursor-wait disabled:opacity-60 ${lastUsed ? "bg-[#fbfaff]" : "bg-white"}`}>
                      <span className="flex min-w-0 items-start gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1b1b24] font-headline text-[15px] leading-6 font-semibold text-[#f2effc]" aria-hidden="true">{workspaceInitial(workspace.name)}</span>
                        <span className="flex min-w-0 flex-col gap-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] leading-5 font-medium text-[#14131f]">{workspace.name}</span>
                            <RoleBadge role={workspace.role} />
                            {lastUsed ? <span className="text-[11px] leading-4 font-medium text-[#5d5c70]">Last used</span> : null}
                          </span>
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-rt-mono text-[11px] leading-4 text-[#5d5c70]">{workspace.slug}</span>
                            {info ? <span className="text-[12px] leading-[18px] text-[#5d5c70]">{info}</span> : null}
                          </span>
                        </span>
                      </span>
                      <span className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-[#e5e3ee] px-2.5 font-label text-[12px] leading-4 font-medium text-[#454555] group-hover:border-[#c6c5d8] group-hover:bg-white">
                        {busyWorkspace === workspace.id ? "Opening…" : "Open"}<ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                      </span>
                    </button>;
                  })}
                </div>
                {openError ? <p role="alert" aria-live="polite" className="text-[13px] leading-5 text-[#ba1a1a]">{openError}</p> : null}
              </section>
            </> : null}
          </>
        )}
      </main>
    </div>
  );
}

function WorkspaceCreateForm({ publicHost, onCancel, showCancel, title = "Workspace details", previewOnly = false }: { publicHost: string; onCancel: () => void; showCancel: boolean; title?: string; previewOnly?: boolean }) {
  const router = useRouter();
  const instanceId = useId().replace(/:/g, "");
  const nameId = `workspace-name-${instanceId}`;
  const slugId = `workspace-slug-${instanceId}`;
  const helperId = `workspace-slug-help-${instanceId}`;
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [nameError, setNameError] = useState("");
  const [slugError, setSlugError] = useState("");
  const [availability, setAvailability] = useState<SlugAvailability>({ kind: "idle" });
  const [formError, setFormError] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (previewOnly || !slug) return;
    const parsed = settingsWorkspaceSlugSchema.safeParse(slug);
    if (!parsed.success) return;
    const abort = new AbortController();
    const timeout = window.setTimeout(() => {
      void fetch(`/api/workspaces/slug-available?slug=${encodeURIComponent(parsed.data)}`, { signal: abort.signal })
        .then(async (response) => {
          const payload = await response.json() as { valid?: boolean; available?: boolean; message?: string; suggestion?: string };
          if (!response.ok) throw new Error(payload.message ?? "Slug check unavailable");
          if (!payload.valid) setAvailability({ kind: "invalid", message: payload.message ?? "Use lowercase letters, numbers and hyphens." });
          else if (payload.available) setAvailability({ kind: "available" });
          else setAvailability({ kind: "taken", suggestion: payload.suggestion });
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setAvailability({ kind: "idle" });
        });
    }, 350);
    return () => { window.clearTimeout(timeout); abort.abort(); };
  }, [slug, previewOnly]);

  function updateName(value: string) {
    setName(value);
    if (nameError && value.trim()) setNameError("");
    setFormError("");
    if (!slugEdited) {
      const generated = slugifyWorkspaceName(value).slice(0, 40).replace(/-+$/g, "");
      setSlug(value.trim() ? generated : "");
      const parsed = settingsWorkspaceSlugSchema.safeParse(generated);
      setAvailability(value.trim()
        ? parsed.success ? { kind: "checking" } : { kind: "invalid", message: parsed.error.issues[0]?.message ?? "Use lowercase letters, numbers and hyphens." }
        : { kind: "idle" });
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (previewOnly) return;
    setFormError("");
    setSlugError("");
    if (!name.trim()) {
      setNameError("Enter a workspace name");
      return;
    }
    setNameError("");
    const parsedSlug = settingsWorkspaceSlugSchema.safeParse(slug);
    if (!parsedSlug.success) {
      setSlugError("Use lowercase letters, numbers and hyphens");
      return;
    }
    setCreating(true);
    try {
      const response = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, slug: parsedSlug.data }),
      });
      const payload = await response.json().catch(() => null) as { redirectTo?: string; error?: { message?: string; field?: string; suggestion?: string | null } } | null;
      if (!response.ok || !payload?.redirectTo) {
        const message = payload?.error?.message ?? "We couldn't create the workspace. Try again.";
        if (payload?.error?.field === "slug" && response.status === 409) {
          setSlugError(message);
          setAvailability({ kind: "taken", suggestion: payload.error.suggestion ?? undefined });
        } else {
          setFormError(message);
        }
        return;
      }
      router.replace(payload.redirectTo);
      router.refresh();
    } catch {
      setFormError("We couldn't create the workspace. Try again.");
    } finally {
      setCreating(false);
    }
  }

  return <section aria-labelledby={`${nameId}-heading`} className="rounded-xl border border-[#e5e3ee] bg-white p-4 sm:p-6">
    <div className="flex items-center justify-between gap-3">
      <h2 id={`${nameId}-heading`} className="font-headline text-[16px] leading-6 font-semibold">{title}</h2>
    </div>
    <form onSubmit={(event) => void submit(event)} className="mt-6 flex flex-col gap-6" noValidate>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:items-start">
      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className="font-label text-[12px] leading-4 font-medium text-[#14131f]">Workspace name</label>
        <input id={nameId} value={name} onChange={(event) => updateName(event.target.value)} disabled={creating} maxLength={60} autoComplete="organization" placeholder="Acme Engineering" aria-invalid={Boolean(nameError)} aria-describedby={`${nameId}-error`} className={`min-h-10 rounded-md border bg-white px-3 text-[15px] leading-[22px] text-[#14131f] outline-none transition-colors placeholder:text-[#7b7a8c] focus:border-[#2226ca] focus:ring-1 focus:ring-[#2226ca] disabled:bg-[#f7f7fa] ${nameError ? "border-[#ba1a1a]" : "border-[#e5e3ee]"}`} />
        <p id={`${nameId}-error`} aria-live="polite" className="min-h-[18px] text-[12px] leading-[18px] text-[#ba1a1a]">{nameError}</p>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={slugId} className="font-label text-[12px] leading-4 font-medium text-[#14131f]">Workspace URL</label>
        <div className={`flex min-h-10 overflow-hidden rounded-md border bg-white focus-within:border-[#2226ca] focus-within:ring-1 focus-within:ring-[#2226ca] ${slugError || availability.kind === "invalid" || availability.kind === "taken" ? "border-[#ba1a1a]" : "border-[#e5e3ee]"}`}>
          <span className="inline-flex shrink-0 items-center border-r border-[#e5e3ee] bg-[#f5f2ff] px-2.5 font-rt-mono text-[11px] leading-4 text-[#5d5c70] sm:px-3">{publicHost}/</span>
          <input id={slugId} value={slug} onChange={(event) => {
            const value = event.target.value;
            const parsed = settingsWorkspaceSlugSchema.safeParse(value);
            setSlugEdited(true);
            setSlug(value);
            setSlugError("");
            setFormError("");
            setAvailability(!value ? { kind: "idle" } : parsed.success ? { kind: "checking" } : { kind: "invalid", message: parsed.error.issues[0]?.message ?? "Use lowercase letters, numbers and hyphens." });
          }} disabled={creating} maxLength={40} autoComplete="off" placeholder="acme-engineering" aria-invalid={Boolean(slugError) || availability.kind === "invalid" || availability.kind === "taken"} aria-describedby={helperId} className="min-w-0 flex-1 bg-transparent px-2.5 font-rt-mono text-[12px] leading-4 text-[#14131f] outline-none placeholder:text-[#7b7a8c] disabled:bg-[#f7f7fa] sm:px-3" />
        </div>
        <p id={helperId} aria-live="polite" className={`min-h-[18px] text-[13px] leading-[18px] ${slugError || availability.kind === "invalid" || availability.kind === "taken" ? "text-[#ba1a1a]" : availability.kind === "available" ? "text-[#065f46]" : "text-[#5d5c70]"}`}>
          {slugError || (availability.kind === "invalid" ? availability.message : availability.kind === "taken" ? <>This URL is already taken.{availability.suggestion ? <> Try <button type="button" onClick={() => { setSlugEdited(true); setSlug(availability.suggestion!); setSlugError(""); }} className="font-medium text-[#2226ca] underline underline-offset-2">{availability.suggestion}</button></> : ""}</> : availability.kind === "available" ? <span className="inline-flex items-center gap-1"><Check aria-hidden="true" className="h-3.5 w-3.5" />Available</span> : availability.kind === "checking" ? "Checking availability…" : "Lowercase letters, numbers and hyphens. You can change it later in Settings.")}
        </p>
      </div>
      </div>
      {formError ? <div role="alert" aria-live="polite" className="rounded-md border border-[#fecaca] bg-[#fef2f2] px-3 py-2.5 text-[13px] leading-5 text-[#991b1b]">{formError}</div> : null}
      <div className="flex flex-col items-start gap-2">
        <div className="flex items-center gap-2">
          <button type="submit" disabled={creating} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#2a2fc9] px-4 text-[13px] leading-5 font-medium text-white transition-colors hover:bg-[#2226ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-65">
            {creating ? <><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />Creating workspace…</> : "Create workspace"}
          </button>
          {showCancel ? <button type="button" disabled={creating} onClick={onCancel} className="min-h-11 rounded-md border border-[#e5e3ee] bg-white px-3 text-[13px] leading-5 font-medium text-[#5d5c70] hover:bg-[#f5f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2226ca] disabled:opacity-60">Cancel</button> : null}
        </div>
        <p className="text-[13px] leading-[18px] text-[#5d5c70]">Next, you&apos;ll connect GitHub and choose which repositories to index.</p>
      </div>
    </form>
  </section>;
}

function MobileCreateSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || !window.matchMedia("(max-width: 767px)").matches) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const firstFrame = window.requestAnimationFrame(() => {
      const first = dialogRef.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)");
      first?.focus();
    });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), a[href]")];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(firstFrame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  return <div className="fixed inset-0 z-50 md:hidden">
    <button type="button" aria-label="Close create workspace" onClick={onClose} className="absolute inset-0 h-full w-full cursor-default bg-[#14131f]/35" />
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Create workspace" tabIndex={-1} className="absolute inset-x-0 bottom-0 max-h-[92svh] overflow-y-auto rounded-t-2xl border border-[#e5e3ee] bg-[#f7f7fa] p-4 pb-[calc(16px+env(safe-area-inset-bottom))] shadow-[0_-12px_32px_-8px_rgba(27,27,36,0.14)]">
      <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-[#c6c5d8]" aria-hidden="true" />
      {children}
    </div>
  </div>;
}
