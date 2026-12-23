"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Command,
  Menu,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
} from "@/components/dashboard/dashboard-sidebar";
import { SettingsContentLayout } from "@/components/settings/settings-layout";
import { SettingsActionModal, SettingsToast } from "@/components/settings/settings-primitives";
import { useSettingsFormState } from "@/lib/settings/use-settings-form-state";
import type { ProfilePreferencesData } from "@/lib/settings/profile-fixture";

interface ProfileDraft { name: string }

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1) return `${parts[0]?.[0] ?? ""}${parts.at(-1)?.[0] ?? ""}`.toUpperCase();
  return (parts[0] ?? "?").slice(0, 2).toUpperCase();
}

function responseMessage(payload: unknown): string | null {
  if (payload && typeof payload === "object" && "error" in payload) {
    const error = payload.error;
    if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  }
  return null;
}

function SectionHeading({ id, title, description }: { id: string; title: string; description: string }) {
  return <div className="flex flex-col gap-1"><h2 id={id} className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">{title}</h2><p className="text-[13px] leading-[18px] text-settings-muted">{description}</p></div>;
}

function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-1 items-center gap-1 border-b border-settings-outline py-4 last:border-b-0 sm:grid-cols-[200px_1fr] sm:gap-4"><span className="text-[14px] leading-5 font-medium text-settings-ink">{label}</span>{children}</div>;
}

export function SettingsProfilePage({
  data,
  mode = "live",
  previewHref = "/dashboard/settings/profile",
  repositories = [],
}: {
  data: ProfilePreferencesData;
  mode?: "live" | "preview";
  previewHref?: string;
  repositories?: readonly { id: string; fullName: string }[];
}) {
  const [savedName, setSavedName] = useState(data.name);
  const [savedEmail, setSavedEmail] = useState(data.email);
  const { draft, setDraft, dirty, markSaved, resetDraft } = useSettingsFormState<ProfileDraft>(
    () => ({ name: data.name }),
    (left, right) => left.name === right.name,
  );
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState("");
  const [formStatus, setFormStatus] = useState("All changes saved");
  const [toast, setToast] = useState<string | null>(null);
  const [emailEditorOpen, setEmailEditorOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(true);
  const [showSearch, setShowSearch] = useState(false);
  const workspace = data.workspaces[0] ?? null;
  const user: DashboardUser = { name: savedName || savedEmail.split("@")[0] || "Developer", email: savedEmail };
  const settingsHref = previewHref;
  const repo = repositories[0] ?? null;

  useEffect(() => {
    document.title = "Profile & Preferences | RepoTapestry";
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setShowSearch(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    function confirmInternalNavigation(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank") return;
      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.href === window.location.href) return;
      if (!window.confirm("You have unsaved profile changes. Leave this page and discard them?")) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", confirmInternalNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", confirmInternalNavigation, true);
    };
  }, [dirty]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFieldError("");
    setToast(null);
    const name = draft.name.trim();
    if (!name) {
      setFieldError("Enter your name.");
      setFormStatus("Your name needs attention");
      return;
    }
    if (name.length > 80) {
      setFieldError("Name must be 80 characters or fewer.");
      setFormStatus("Your name needs attention");
      return;
    }
    if (!dirty) return;

    setSaving(true);
    setFormStatus("Saving changes…");
    try {
      if (mode === "preview") {
        setSavedName(name);
        markSaved({ name });
        setFormStatus("Preview changes saved locally");
        setToast("Preview only: changes were not sent to an account.");
        return;
      }
      const response = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(responseMessage(payload) ?? "Could not save your profile.");
      const result = payload && typeof payload === "object" && "profile" in payload ? payload.profile : null;
      const saved = result && typeof result === "object" && "name" in result && typeof result.name === "string" ? result.name : name;
      setSavedName(saved);
      markSaved({ name: saved });
      setFormStatus("All changes saved");
      setToast("Profile updated.");
    } catch (error) {
      setFormStatus("Changes not saved");
      setToast(error instanceof Error ? error.message : "Could not save your profile.");
    } finally {
      setSaving(false);
    }
  }

  async function requestEmailChange() {
    setEmailError("");
    const normalizedEmail = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setEmailError("Enter a valid email address.");
      return;
    }
    if (normalizedEmail === savedEmail.toLowerCase()) {
      setEmailError("Enter a different email address.");
      return;
    }
    if (mode === "preview") {
      setEmailCodeSent(true);
      setToast("Preview only: no verification email was sent.");
      return;
    }
    if (!data.emailDeliveryAvailable) {
      setEmailError("Email delivery is not configured, so the address cannot be verified yet.");
      return;
    }
    setEmailBusy(true);
    try {
      const response = await fetch("/api/user/email-change/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newEmail: normalizedEmail }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(responseMessage(payload) ?? "Email change could not be started.");
      setEmailCodeSent(true);
      setToast(`If the address can be changed, a verification code was sent to ${normalizedEmail}.`);
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : "Email change could not be started.");
    } finally {
      setEmailBusy(false);
    }
  }

  async function verifyEmailChange() {
    setEmailError("");
    const normalizedEmail = newEmail.trim().toLowerCase();
    if (!/^\d{6}$/.test(emailCode)) {
      setEmailError("Enter the six-digit verification code.");
      return;
    }
    if (mode === "preview") {
      setSavedEmail(normalizedEmail);
      setEmailEditorOpen(false);
      setToast("Preview only: the email address was not changed.");
      return;
    }
    setEmailBusy(true);
    try {
      const response = await fetch("/api/user/email-change/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newEmail: normalizedEmail, otp: emailCode }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(responseMessage(payload) ?? "The code could not be verified. Check it and try again.");
      setSavedEmail(normalizedEmail);
      setEmailEditorOpen(false);
      setEmailCodeSent(false);
      setEmailCode("");
      setNewEmail("");
      setToast("Email address updated.");
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : "The code could not be verified. Check it and try again.");
    } finally {
      setEmailBusy(false);
    }
  }

  async function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDeleteError("");
    if (deleteConfirmation !== "DELETE") {
      setDeleteError("Type DELETE to confirm account removal.");
      return;
    }
    if (data.passwordEnabled && !deletePassword) {
      setDeleteError("Enter your current password to delete this account.");
      return;
    }
    if (mode === "preview") {
      setDeleteOpen(false);
      setToast("Preview only: your account was not deleted.");
      return;
    }
    setDeleteBusy(true);
    try {
      const response = await fetch("/api/user/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: deleteConfirmation, ...(deletePassword ? { password: deletePassword } : {}) }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(responseMessage(payload) ?? "Account deletion could not be completed.");
      router.replace("/sign-in?accountDeleted=1");
      router.refresh();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Account deletion could not be completed.");
      setDeleteBusy(false);
    }
  }

  function cancelChanges() {
    resetDraft();
    setFieldError("");
    setFormStatus("All changes saved");
  }

  function handleSearchChoose() {
    setShowSearch(false);
  }

  const mobileMenuButton = <button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="settings-action inline-flex h-8 w-8 items-center justify-center rounded-xl border border-settings-outline bg-settings-surface text-settings-muted lg:hidden"><Menu aria-hidden="true" className="h-4 w-4" /></button>;
  const workspaceId = workspace?.id;
  const workspaceName = workspace?.slug ?? "Your account";

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink">
      <DashboardSidebar
        user={user}
        repositories={repositories}
        selectedRepository={repo}
        workspaces={data.workspaces}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        architectureHref={workspaceId ? `/dashboard/architecture?workspace=${encodeURIComponent(workspaceId)}` : "/workspaces"}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onCloseMobile={() => setMobileOpen(false)}
        onSelectRepository={() => undefined}
        activeItem="settings"
        settingsActive
        settingsHref={settingsHref}
        workspaceName={workspaceName}
        workspaceId={workspaceId}
        isDemoWorkspace={false}
        evolutionLayout
        hideWorkspaceContext={!workspace}
      />

      <div className={`settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 ${collapsed ? "lg:ml-16" : "lg:ml-[240px]"}`}>
        <DashboardHeader
          user={user}
          onOpenSearch={() => setShowSearch(true)}
          mobileMenuButton={mobileMenuButton}
          workspaceName={workspaceName}
          subBreadcrumb="Settings"
          pageTitle="Profile & Preferences"
          notifications={[]}
          compact
          compactSearch
          showAccountControls={false}
        />

        <SettingsContentLayout previewHref={previewHref} active="profile-preferences" workspaceId={workspaceId} showWorkspaceSettings={Boolean(workspace)}>
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6">
            <header className="flex flex-col gap-1 border-b border-settings-outline pb-4">
              <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">Profile &amp; Preferences</h1>
              <p className="text-[15px] leading-[22px] text-settings-muted">Manage your personal identity and how you work in RepoTapestry.</p>
            </header>

            <section aria-labelledby="profile-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <SectionHeading id="profile-heading" title="Profile" description="Your personal identity across RepoTapestry." />
              <div className="flex flex-col justify-between gap-4 py-2 sm:flex-row sm:items-center">
                <div className="flex items-center gap-4">
                  <span aria-label={`${initials(draft.name || data.email)} initials`} className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-settings-outline bg-settings-avatar text-[16px] font-semibold text-settings-avatar-ink">{initials(draft.name || data.email)}</span>
                  <span className="flex flex-col gap-1">
                    <span className="text-[14px] leading-5 font-medium text-settings-ink">{savedName || data.email.split("@")[0]}</span>
                    <span className="text-[13px] leading-[18px] text-settings-muted">Profile photo upload is not available.</span>
                  </span>
                </div>
              </div>

              <form onSubmit={saveProfile} className="flex flex-col border-t border-settings-outline">
                <FieldRow label="Full name">
                  <div className="w-full sm:max-w-sm">
                    <label htmlFor="profile-full-name" className="sr-only">Full name</label>
                    <input id="profile-full-name" name="name" value={draft.name} onChange={(event) => { setDraft({ name: event.target.value }); setFieldError(""); setFormStatus("Unsaved changes"); }} maxLength={80} required aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? "profile-name-error" : undefined} disabled={saving} className="settings-field min-h-10 w-full rounded-md border border-settings-outline bg-settings-surface px-2 text-[13px] leading-[18px] text-settings-ink disabled:opacity-60" />
                    {fieldError ? <p id="profile-name-error" role="alert" className="mt-1 text-[13px] leading-[18px] text-settings-danger">{fieldError}</p> : null}
                  </div>
                </FieldRow>
                <FieldRow label="Email address">
                  <div className="flex w-full flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] leading-[18px] text-settings-muted"><span className="break-all">{savedEmail}</span><button type="button" disabled={!data.emailDeliveryAvailable || emailBusy} onClick={() => { setEmailEditorOpen((open) => !open); setEmailError(""); setNewEmail(""); setEmailCode(""); setEmailCodeSent(false); }} className="settings-action min-h-8 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-ink transition-colors hover:bg-settings-hover disabled:cursor-not-allowed disabled:opacity-50" title={!data.emailDeliveryAvailable ? "Email delivery is not configured." : undefined}>{emailEditorOpen ? "Cancel" : "Change email"}</button></div>
                    {!data.emailDeliveryAvailable ? <p className="text-[12px] leading-4 text-settings-muted">Email delivery is not configured, so email changes are unavailable.</p> : null}
                    {emailEditorOpen && data.emailDeliveryAvailable ? <div className="flex flex-col gap-2 rounded-md border border-settings-outline bg-settings-canvas p-3">
                      <label htmlFor="profile-new-email" className="text-[12px] leading-4 font-medium text-settings-ink">{emailCodeSent ? "Verification code sent to the new address" : "New email address"}</label>
                      <input id="profile-new-email" type="email" autoComplete="email" value={newEmail} onChange={(event) => { setNewEmail(event.target.value); setEmailError(""); }} required disabled={emailBusy || emailCodeSent} className="settings-field min-h-9 w-full rounded-md border border-settings-outline bg-settings-surface px-3 text-[13px] leading-[18px] text-settings-ink disabled:opacity-60" />
                      {emailCodeSent ? <><label htmlFor="profile-email-code" className="text-[12px] leading-4 font-medium text-settings-ink">Six-digit verification code</label><input id="profile-email-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={emailCode} onChange={(event) => { setEmailCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setEmailError(""); }} required disabled={emailBusy} className="settings-field min-h-9 w-full rounded-md border border-settings-outline bg-settings-surface px-3 font-rt-mono text-[13px] leading-[18px] text-settings-ink disabled:opacity-60" /></> : null}
                      {emailError ? <p role="alert" className="text-[12px] leading-4 text-settings-danger">{emailError}</p> : null}
                      <button type="button" onClick={() => void (emailCodeSent ? verifyEmailChange() : requestEmailChange())} disabled={emailBusy || (emailCodeSent && emailCode.length !== 6)} className="self-start min-h-8 rounded-md bg-settings-accent px-3 text-[12px] leading-4 font-medium text-white transition-colors hover:bg-settings-accent-hover disabled:cursor-not-allowed disabled:opacity-50">{emailBusy ? "Working…" : emailCodeSent ? "Verify and change email" : "Send verification code"}</button>
                    </div> : null}
                  </div>
                </FieldRow>
                <FieldRow label="GitHub identity">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] leading-[18px]">
                    <span className="flex items-center gap-2"><span className="font-rt-mono text-[12px] text-settings-ink">GitHub account</span><span className={data.githubConnected ? "text-emerald-700" : "text-settings-muted"}>· {data.githubConnected ? "connected" : "not connected"}</span></span>
                    {workspaceId ? <a href={`/dashboard/settings/github?workspace=${encodeURIComponent(workspaceId)}`} className="text-[12px] leading-4 font-medium text-settings-accent hover:underline">GitHub settings</a> : <span className="text-[12px] leading-4 text-settings-muted">No workspace is available for repository settings.</span>}
                  </div>
                </FieldRow>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-4">
                  <span role="status" aria-live="polite" className="text-[13px] leading-[18px] text-settings-muted">{formStatus}</span>
                  <div className="ml-auto flex items-center gap-2">
                    <button type="button" onClick={cancelChanges} disabled={!dirty || saving} className="settings-action min-h-9 rounded-md border border-settings-outline bg-settings-surface px-4 text-[12px] leading-4 font-medium text-settings-ink transition-colors hover:bg-settings-hover disabled:cursor-not-allowed disabled:opacity-45">Cancel</button>
                    <button type="submit" disabled={!dirty || saving} className="min-h-9 rounded-md bg-settings-accent px-4 text-[12px] leading-4 font-medium text-white transition-colors hover:bg-settings-accent-hover disabled:cursor-not-allowed disabled:opacity-45">{saving ? "Saving…" : "Save changes"}</button>
                  </div>
                </div>
              </form>
            </section>

            <section aria-labelledby="appearance-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <SectionHeading id="appearance-heading" title="Appearance" description="Theme and density controls are not available yet. RepoTapestry currently uses its default light appearance and spacing." />
            </section>

            <section aria-labelledby="shortcuts-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <SectionHeading id="shortcuts-heading" title="Keyboard shortcuts" description="These shortcuts are currently available in the parts of RepoTapestry listed below." />
              <div className="grid grid-cols-1 gap-8 border-t border-settings-outline pt-3 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <h3 className="pb-1 text-[12px] leading-4 font-semibold tracking-[0.1em] text-settings-muted">GLOBAL</h3>
                  <div className="flex items-center justify-between py-1 text-[13px] leading-[18px] text-settings-muted"><span>Open command palette</span><kbd className="rounded-sm border border-settings-outline bg-settings-surface px-2 py-1 font-rt-mono text-[12px] leading-4 font-medium text-settings-ink"><Command aria-hidden="true" className="mr-0.5 inline h-3 w-3" />K</kbd></div>
                  <div className="flex items-center justify-between py-1 text-[13px] leading-[18px] text-settings-muted"><span>Focus search (Code Search)</span><kbd className="rounded-sm border border-settings-outline bg-settings-surface px-2 py-1 font-rt-mono text-[12px] leading-4 font-medium text-settings-ink">/</kbd></div>
                </div>
                <div className="flex flex-col gap-2">
                  <h3 className="pb-1 text-[12px] leading-4 font-semibold tracking-[0.1em] text-settings-muted">AI INVESTIGATIONS</h3>
                  <div className="flex items-center justify-between py-1 text-[13px] leading-[18px] text-settings-muted"><span>Next investigation step</span><kbd className="rounded-sm border border-settings-outline bg-settings-surface px-2 py-1 font-rt-mono text-[12px] leading-4 font-medium text-settings-ink">J</kbd></div>
                  <div className="flex items-center justify-between py-1 text-[13px] leading-[18px] text-settings-muted"><span>Previous investigation step</span><kbd className="rounded-sm border border-settings-outline bg-settings-surface px-2 py-1 font-rt-mono text-[12px] leading-4 font-medium text-settings-ink">K</kbd></div>
                </div>
              </div>
            </section>

            <section aria-labelledby="notifications-heading" className="flex flex-col gap-4">
              <SectionHeading id="notifications-heading" title="Notifications" description="Per-user notification preferences and general email notifications are not available yet." />
              <p className="border-t border-settings-outline pt-4 text-[13px] leading-[18px] text-settings-muted">The dashboard currently derives activity notices from workspace data. Workspace invitation emails are handled separately.</p>
            </section>

            <section aria-labelledby="account-danger-heading" className="flex flex-col gap-4 border-t border-settings-outline pt-6">
              <SectionHeading id="account-danger-heading" title="Danger zone" description="Permanently delete your RepoTapestry account and personal sign-in data." />
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-settings-danger-outline bg-settings-surface p-4 sm:flex-row sm:items-center">
                <div className="flex flex-col gap-1"><h3 className="text-[14px] leading-5 font-medium text-settings-ink">Delete account</h3><p className="max-w-[470px] text-[13px] leading-[18px] text-settings-muted">Your personal account, sessions and sign-in records will be deleted. Saved workspace investigations will remain and show you as a former member. Workspace owners must transfer ownership first.</p></div>
                <button type="button" onClick={() => { setDeleteOpen(true); setDeleteError(""); setDeleteConfirmation(""); setDeletePassword(""); }} className="settings-danger-action min-h-9 shrink-0 rounded-md border border-settings-danger-outline bg-settings-surface px-4 text-[12px] leading-4 font-medium text-settings-danger">Delete account</button>
              </div>
            </section>
          </div>
        </SettingsContentLayout>
      </div>

      <DashboardSearchDialog
        open={showSearch}
        onClose={() => setShowSearch(false)}
        onChoose={handleSearchChoose}
        repositoryResults={[]}
        investigationResults={[]}
        symbolResults={[]}
        settingsHref={previewHref}
        settingsTitle="Settings > Profile & Preferences"
      />
      <SettingsToast message={toast} onDismiss={() => setToast(null)} />
      <SettingsActionModal
        open={deleteOpen}
        title="Delete account"
        onClose={() => { if (!deleteBusy) setDeleteOpen(false); }}
        footer={<><button type="button" onClick={() => setDeleteOpen(false)} disabled={deleteBusy} className="settings-action min-h-9 rounded-md border border-settings-outline bg-settings-surface px-4 text-[12px] leading-4 font-medium text-settings-ink disabled:opacity-50">Cancel</button><button type="submit" form="delete-account-form" disabled={deleteBusy || deleteConfirmation !== "DELETE" || (data.passwordEnabled && !deletePassword)} className="settings-danger-solid settings-action min-h-9 rounded-md px-4 text-[12px] leading-4 font-medium text-white disabled:cursor-not-allowed disabled:opacity-50">{deleteBusy ? "Deleting…" : "Delete account"}</button></>}
      >
        <p className="text-[13px] leading-[18px] text-settings-muted">This permanently removes your account and signs you out. Workspace investigations remain with the creator shown as a former member. If you own a workspace, transfer ownership before deletion.</p>
        <form id="delete-account-form" onSubmit={deleteAccount} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1"><label htmlFor="delete-account-confirmation" className="text-[13px] leading-[18px] font-medium text-settings-ink">Type DELETE to continue</label><input id="delete-account-confirmation" autoComplete="off" value={deleteConfirmation} onChange={(event) => { setDeleteConfirmation(event.target.value); setDeleteError(""); }} disabled={deleteBusy} className="settings-field min-h-10 rounded-md border border-settings-outline bg-settings-surface px-3 font-rt-mono text-[13px] leading-[18px] text-settings-ink disabled:opacity-60" /></div>
          {data.passwordEnabled ? <div className="flex flex-col gap-1"><label htmlFor="delete-account-password" className="text-[13px] leading-[18px] font-medium text-settings-ink">Current password</label><input id="delete-account-password" type="password" autoComplete="current-password" value={deletePassword} onChange={(event) => { setDeletePassword(event.target.value); setDeleteError(""); }} disabled={deleteBusy} className="settings-field min-h-10 rounded-md border border-settings-outline bg-settings-surface px-3 text-[13px] leading-[18px] text-settings-ink disabled:opacity-60" /></div> : <p className="text-[12px] leading-4 text-settings-muted">Your account has no password sign-in method. Recent sign-in is required before deletion.</p>}
          {deleteError ? <p role="alert" className="text-[12px] leading-4 text-settings-danger">{deleteError}</p> : null}
        </form>
      </SettingsActionModal>
    </div>
  );
}
