"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Command, KeyRound, Laptop, LockKeyhole, Menu, Shield, Smartphone } from "lucide-react";
import { DashboardHeader, DashboardSearchDialog, type DashboardUser } from "@/components/dashboard/dashboard-header";
import { DashboardSidebar } from "@/components/dashboard/dashboard-sidebar";
import { SettingsContentLayout } from "@/components/settings/settings-layout";
import { SettingsActionModal, SettingsToast } from "@/components/settings/settings-primitives";
import { validatePassword } from "@/lib/auth/password-policy";

export type SecurityEventType = "ACCOUNT_CREATED" | "SIGNED_IN_EMAIL" | "SIGNED_IN_GITHUB" | "PASSWORD_CHANGED" | "SESSION_REVOKED" | "OTHER_SESSIONS_REVOKED";

export interface SecuritySessionView {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgentLabel: string;
  current: boolean;
}

export interface SecurityEventView {
  id: string;
  type: SecurityEventType;
  ipAddress: string | null;
  userAgentLabel: string;
  createdAt: string;
}

export interface SecuritySettingsData {
  name: string;
  email: string;
  githubConnected: boolean;
  passwordEnabled: boolean;
  workspaces: Array<{ id: string; name: string; slug: string; role: "OWNER" | "ADMIN" | "MEMBER" }>;
  sessions: SecuritySessionView[];
  events: SecurityEventView[];
}

type PendingAction = { kind: "revoke"; session: SecuritySessionView } | { kind: "revoke-others" } | null;

function responseMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || !("error" in payload)) return null;
  const error = payload.error;
  return error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : null;
}

function relativeTime(value: string): string {
  const age = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(age / 60_000);
  if (minutes < 1) return "Active now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function eventTitle(type: SecurityEventType): string {
  switch (type) {
    case "ACCOUNT_CREATED": return "Account created";
    case "SIGNED_IN_EMAIL": return "Signed in with email and password";
    case "SIGNED_IN_GITHUB": return "Signed in with GitHub";
    case "PASSWORD_CHANGED": return "Password changed";
    case "SESSION_REVOKED": return "Session revoked";
    case "OTHER_SESSIONS_REVOKED": return "Signed out of other devices";
  }
}

function SectionHeading({ id, title, description }: { id?: string; title: string; description?: string }) {
  return <div className="flex flex-col gap-1"><h2 id={id} className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">{title}</h2>{description ? <p className="text-[13px] leading-[18px] text-settings-muted">{description}</p> : null}</div>;
}

function DeviceIcon({ label }: { label: string }) {
  return /iOS|Android/i.test(label) ? <Smartphone aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-settings-muted" /> : <Laptop aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-settings-muted" />;
}

export function SettingsSecurityPage({
  data,
  mode = "live",
  previewHref = "/dashboard/settings/security",
}: {
  data: SecuritySettingsData;
  mode?: "live" | "preview";
  previewHref?: string;
}) {
  const [sessions, setSessions] = useState(data.sessions);
  const [events, setEvents] = useState(data.events);
  const [showPassword, setShowPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [action, setAction] = useState<PendingAction>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(true);
  const [showSearch, setShowSearch] = useState(false);
  const workspace = data.workspaces[0] ?? null;
  const user: DashboardUser = { name: data.name || data.email.split("@")[0] || "Developer", email: data.email };
  const workspaceId = workspace?.id;
  const workspaceName = workspace?.slug ?? "Your account";

  useEffect(() => { document.title = "Security | RepoTapestry"; }, []);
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

  async function refreshSecurity() {
    if (mode === "preview") return;
    const [sessionResponse, eventResponse] = await Promise.all([
      fetch("/api/user/security/sessions", { cache: "no-store" }),
      fetch("/api/user/security/events", { cache: "no-store" }),
    ]);
    if (!sessionResponse.ok || !eventResponse.ok) return;
    const sessionPayload = await sessionResponse.json() as { sessions?: SecuritySessionView[] };
    const eventPayload = await eventResponse.json() as { events?: SecurityEventView[] };
    if (sessionPayload.sessions) setSessions(sessionPayload.sessions);
    if (eventPayload.events) setEvents(eventPayload.events);
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError("");
    const policyError = validatePassword(newPassword);
    if (policyError) {
      setPasswordError(policyError);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("The new passwords do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      if (mode === "preview") {
        setToast("Preview only: no password was changed.");
      } else {
        const response = await fetch("/api/user/security/password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ currentPassword, newPassword }),
        });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) throw new Error(responseMessage(payload) ?? "Password could not be changed.");
        setToast("Password changed. Other sessions were signed out.");
        await refreshSecurity();
      }
      setShowPassword(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (error) {
      setPasswordError(error instanceof Error ? error.message : "Password could not be changed.");
    } finally {
      setPasswordBusy(false);
    }
  }

  async function confirmSessionAction() {
    if (!action) return;
    setActionBusy(true);
    try {
      if (mode === "preview") {
        if (action.kind === "revoke") setSessions((current) => current.filter((session) => session.id !== action.session.id));
        else setSessions((current) => current.filter((session) => session.current));
        setToast("Preview only: session changes were not sent to an account.");
      } else if (action.kind === "revoke") {
        const response = await fetch(`/api/user/security/sessions/${encodeURIComponent(action.session.id)}/revoke`, { method: "POST" });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) throw new Error(responseMessage(payload) ?? "Could not revoke this session.");
        setToast("Session revoked.");
        await refreshSecurity();
      } else {
        const response = await fetch("/api/user/security/sessions/revoke-others", { method: "POST" });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) throw new Error(responseMessage(payload) ?? "Could not sign out other devices.");
        setToast("Other devices were signed out.");
        await refreshSecurity();
      }
      setAction(null);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Could not update sessions.");
      setAction(null);
    } finally {
      setActionBusy(false);
    }
  }

  const mobileMenuButton = <button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="settings-action inline-flex h-8 w-8 items-center justify-center rounded-xl border border-settings-outline bg-settings-surface text-settings-muted lg:hidden"><Menu aria-hidden="true" className="h-4 w-4" /></button>;

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink">
      <DashboardSidebar
        user={user}
        repositories={[]}
        selectedRepository={null}
        workspaces={data.workspaces.map((item) => ({ ...item, role: "MEMBER" as const }))}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        architectureHref={workspaceId ? `/dashboard/architecture?workspace=${encodeURIComponent(workspaceId)}` : "/workspaces"}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onCloseMobile={() => setMobileOpen(false)}
        onSelectRepository={() => undefined}
        activeItem="settings"
        settingsActive
        settingsHref={previewHref}
        workspaceName={workspaceName}
        workspaceId={workspaceId}
        isDemoWorkspace={false}
        evolutionLayout
        hideWorkspaceContext={!workspace}
      />
      <div className={`settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 ${collapsed ? "lg:ml-16" : "lg:ml-[240px]"}`}>
        <DashboardHeader user={user} onOpenSearch={() => setShowSearch(true)} mobileMenuButton={mobileMenuButton} workspaceName={workspaceName} subBreadcrumb="Settings" pageTitle="Security" notifications={[]} compact compactSearch showAccountControls={false} />
        <SettingsContentLayout previewHref={previewHref} active="security" workspaceId={workspaceId} showWorkspaceSettings={Boolean(workspace)}>
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 pb-8">
            <header className="flex flex-col gap-1 border-b border-settings-outline pb-4">
              <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">Security</h1>
              <p className="text-[15px] leading-[22px] text-settings-muted">Sign-in methods, two-factor authentication and active sessions for your account.</p>
            </header>

            <section aria-labelledby="signin-methods-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <SectionHeading id="signin-methods-heading" title="Sign-in methods" description="Credentials used to access your personal RepoTapestry account." />
              <div className="flex flex-col border-t border-settings-outline">
                <div className="flex items-center justify-between gap-4 border-b border-settings-outline py-4">
                  <div className="flex items-start gap-3"><span className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-settings-hover text-settings-muted"><Command aria-hidden="true" className="h-4 w-4" /></span><div><p className="text-[14px] leading-5 font-medium text-settings-ink">GitHub</p><p className="mt-1 text-[13px] leading-[18px] text-settings-muted">{data.githubConnected ? "Connected sign-in method" : "No GitHub sign-in is connected."}</p></div></div>
                  <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[12px] leading-4 font-medium ${data.githubConnected ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-settings-outline bg-settings-surface text-settings-muted"}`}>{data.githubConnected ? "Connected" : "Not connected"}</span>
                </div>
                <div className="flex items-center justify-between gap-4 py-4">
                  <div className="flex items-start gap-3"><span className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-settings-hover text-settings-muted"><LockKeyhole aria-hidden="true" className="h-4 w-4" /></span><div><p className="text-[14px] leading-5 font-medium text-settings-ink">Email &amp; password</p><p className="mt-1 text-[13px] leading-[18px] text-settings-muted">{data.email} · {data.passwordEnabled ? "Password set" : "No password sign-in is set."}</p></div></div>
                  <button type="button" disabled={!data.passwordEnabled} onClick={() => { setPasswordError(""); setShowPassword(true); }} className="settings-action min-h-9 shrink-0 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-ink transition-colors hover:bg-settings-hover disabled:cursor-not-allowed disabled:opacity-45">Change password</button>
                </div>
              </div>
            </section>

            <section aria-labelledby="two-factor-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <SectionHeading id="two-factor-heading" title="Two-factor authentication" description="GitHub sign-ins rely on GitHub’s own two-factor settings." />
              <div className="flex items-center justify-between gap-4 border-y border-settings-outline py-4">
                <div className="flex items-start gap-3"><Shield aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-settings-muted" /><div><p className="text-[14px] leading-5 font-medium text-settings-ink">Authenticator app: Not set up</p><p className="mt-1 text-[13px] leading-[18px] text-settings-muted">TOTP enrollment and recovery are not available yet.</p></div></div>
                <button type="button" disabled title="Coming soon" className="settings-action min-h-9 shrink-0 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-muted disabled:cursor-not-allowed disabled:opacity-60">Coming soon</button>
              </div>
              <div className="flex items-center justify-between gap-4 border-b border-settings-outline pb-4">
                <div className="flex items-start gap-3"><KeyRound aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-settings-muted" /><div><p className="text-[14px] leading-5 font-medium text-settings-ink">Recovery codes</p><p className="mt-1 text-[13px] leading-[18px] text-settings-muted">Not available yet.</p></div></div>
                <button type="button" disabled title="Coming soon" className="settings-action min-h-9 shrink-0 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-muted disabled:cursor-not-allowed disabled:opacity-60">Coming soon</button>
              </div>
            </section>

            <section aria-labelledby="sessions-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <div className="flex flex-wrap items-end justify-between gap-3"><SectionHeading id="sessions-heading" title="Active sessions" description="Devices currently signed in to your personal account." /><button type="button" disabled={sessions.filter((item) => !item.current).length === 0} onClick={() => setAction({ kind: "revoke-others" })} className="settings-action min-h-9 rounded-md border border-settings-danger-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-danger transition-colors hover:bg-settings-danger-hover disabled:cursor-not-allowed disabled:opacity-45">Sign out of all other devices</button></div>
              {sessions.length ? <div className="overflow-hidden rounded-lg border border-settings-outline bg-settings-surface">{sessions.map((item) => <div key={item.id} className="flex items-center justify-between gap-4 border-b border-settings-outline px-4 py-3 last:border-b-0"><div className="flex min-w-0 items-start gap-3"><DeviceIcon label={item.userAgentLabel} /><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="text-[13px] leading-[18px] font-medium text-settings-ink">{item.userAgentLabel}</p>{item.current ? <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] leading-4 font-medium text-emerald-800">Current session</span> : null}</div><p className="mt-1 text-[12px] leading-4 text-settings-muted">{item.ipAddress ? `IP ${item.ipAddress} · ` : ""}{item.current ? "Active now" : relativeTime(item.lastActiveAt)}</p></div></div>{item.current ? null : <button type="button" onClick={() => setAction({ kind: "revoke", session: item })} className="settings-action min-h-8 shrink-0 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-ink transition-colors hover:bg-settings-hover">Revoke</button>}</div>)}</div> : <p className="rounded-lg border border-settings-outline bg-settings-surface px-4 py-5 text-[13px] leading-[18px] text-settings-muted">No active sessions were found.</p>}
            </section>

            <section aria-labelledby="activity-heading" className="flex flex-col gap-4">
              <SectionHeading id="activity-heading" title="Recent sign-in activity" description="Recent authentication and credential events on your account." />
              {events.length ? <ol className="border-t border-settings-outline">{events.map((item) => <li key={item.id} className="flex items-start justify-between gap-4 border-b border-settings-outline py-3"><div className="min-w-0"><p className="text-[13px] leading-[18px] font-medium text-settings-ink">{eventTitle(item.type)}</p><p className="mt-1 text-[12px] leading-4 text-settings-muted">{item.ipAddress ? `IP ${item.ipAddress}` : "IP unavailable"} · {item.userAgentLabel}</p></div><time dateTime={item.createdAt} className="shrink-0 text-[12px] leading-4 text-settings-muted">{relativeTime(item.createdAt)}</time></li>)}</ol> : <p className="border-t border-settings-outline pt-3 text-[13px] leading-[18px] text-settings-muted">No sign-in activity has been recorded yet.</p>}
            </section>
          </div>
        </SettingsContentLayout>
      </div>

      <SettingsActionModal open={showPassword} title="Change password" onClose={() => { if (!passwordBusy) setShowPassword(false); }} footer={null}>
        <form onSubmit={changePassword} className="flex flex-col gap-4">
          <p className="text-[13px] leading-[18px] text-settings-muted">Enter your current password, then choose a password with 8–128 characters, one uppercase letter and one number. Avoid common passwords. Other signed-in devices will be signed out after the change.</p>
          <label className="flex flex-col gap-1 text-[13px] leading-[18px] font-medium text-settings-ink">Current password<input autoComplete="current-password" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required maxLength={128} className="settings-field min-h-10 rounded-md border border-settings-outline bg-settings-surface px-3 text-[13px] leading-[18px] font-normal" /></label>
          <label className="flex flex-col gap-1 text-[13px] leading-[18px] font-medium text-settings-ink">New password<input autoComplete="new-password" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required minLength={8} maxLength={128} className="settings-field min-h-10 rounded-md border border-settings-outline bg-settings-surface px-3 text-[13px] leading-[18px] font-normal" /></label>
          <label className="flex flex-col gap-1 text-[13px] leading-[18px] font-medium text-settings-ink">Confirm new password<input autoComplete="new-password" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required minLength={8} maxLength={128} className="settings-field min-h-10 rounded-md border border-settings-outline bg-settings-surface px-3 text-[13px] leading-[18px] font-normal" /></label>
          {passwordError ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{passwordError}</p> : null}
          <div className="flex justify-end gap-2 border-t border-settings-outline pt-3"><button type="button" disabled={passwordBusy} onClick={() => setShowPassword(false)} className="settings-action min-h-9 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-ink">Cancel</button><button type="submit" disabled={passwordBusy} className="min-h-9 rounded-md bg-settings-accent px-3 text-[12px] leading-4 font-medium text-white disabled:opacity-60">{passwordBusy ? "Changing…" : "Change password"}</button></div>
        </form>
      </SettingsActionModal>

      <SettingsActionModal open={Boolean(action)} title={action?.kind === "revoke-others" ? "Sign out of other devices?" : "Revoke this session?"} onClose={() => { if (!actionBusy) setAction(null); }} footer={null}>
        {action ? <div className="flex flex-col gap-4"><p className="text-[13px] leading-[18px] text-settings-muted">{action.kind === "revoke-others" ? "Other sessions will be signed out. This current session will stay active." : `This will sign out ${action.session.userAgentLabel}. Your current session will stay active.`}</p><div className="flex justify-end gap-2 border-t border-settings-outline pt-3"><button type="button" disabled={actionBusy} onClick={() => setAction(null)} className="settings-action min-h-9 rounded-md border border-settings-outline bg-settings-surface px-3 text-[12px] leading-4 font-medium text-settings-ink">Cancel</button><button type="button" disabled={actionBusy} onClick={confirmSessionAction} className="min-h-9 rounded-md bg-settings-danger px-3 text-[12px] leading-4 font-medium text-white disabled:opacity-60">{actionBusy ? "Signing out…" : action.kind === "revoke-others" ? "Sign out other devices" : "Revoke session"}</button></div></div> : null}
      </SettingsActionModal>
      <DashboardSearchDialog open={showSearch} onClose={() => setShowSearch(false)} onChoose={() => setShowSearch(false)} repositoryResults={[]} investigationResults={[]} symbolResults={[]} settingsHref={previewHref} settingsTitle="Settings > Security" />
      <SettingsToast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
