import type { ReactNode } from "react";
import {
  Activity,
  Code2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  UserRound,
} from "lucide-react";

export type SettingsPageKey = "general" | "github" | "members" | "ai-data" | "indexing" | "profile-preferences" | "security";

export function SettingsSubnav({
  previewHref,
  active = "general",
  workspaceId,
  showWorkspaceSettings = true,
}: {
  previewHref: string;
  active?: SettingsPageKey;
  workspaceId?: string;
  showWorkspaceSettings?: boolean;
}) {
  const links = {
    general: workspaceId ? `/dashboard/settings?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings",
    github: workspaceId ? `/dashboard/settings/github?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings/github",
    members: workspaceId ? `/dashboard/settings/members?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings/members",
    "ai-data": workspaceId ? `/dashboard/settings/ai-data?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings/ai-data",
    indexing: workspaceId ? `/dashboard/settings/indexing?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings/indexing",
  };
  const generalHref = previewHref.includes("/preview") ? "/dashboard/settings/preview" : links.general;
  const githubHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/github" : links.github;
  const membersHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/members" : links.members;
  const aiDataHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/ai-data" : links["ai-data"];
  const indexingHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/indexing" : links.indexing;
  const profileHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/profile" : "/dashboard/settings/profile";
  const securityHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/security" : "/dashboard/settings/security";
  return (
    <aside className="settings-subnav w-full shrink-0 border-b border-settings-outline bg-settings-canvas px-4 py-2 lg:w-[220px] lg:border-r lg:border-b-0 lg:px-4 lg:py-6">
      <nav aria-label="Settings" className="flex gap-5 overflow-x-auto lg:flex-col lg:gap-6">
        {showWorkspaceSettings ? <div className="flex shrink-0 flex-col gap-1">
          <h2 className="px-2 pb-1 text-[12px] leading-4 font-semibold tracking-[0.1em] text-settings-muted">
            WORKSPACE
          </h2>
          <a
            href={generalHref}
            aria-current={active === "general" ? "page" : undefined}
            className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "general" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}
          >
            <SlidersHorizontal aria-hidden="true" className={`h-3.5 w-3.5 ${active === "general" ? "text-settings-accent" : ""}`} />
            General
          </a>
          <a
            href={githubHref}
            aria-current={active === "github" ? "page" : undefined}
            className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "github" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}
          >
            <Code2 aria-hidden="true" className={`h-3.5 w-3.5 ${active === "github" ? "text-settings-accent" : ""}`} />
            GitHub
          </a>
          <a
            href={membersHref}
            aria-current={active === "members" ? "page" : undefined}
            className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "members" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}
          >
            <UserRound aria-hidden="true" className={`h-3.5 w-3.5 ${active === "members" ? "text-settings-accent" : ""}`} />
            Members
          </a>
          <a href={indexingHref} aria-current={active === "indexing" ? "page" : undefined} className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "indexing" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}>
            <Activity aria-hidden="true" className={`h-3.5 w-3.5 ${active === "indexing" ? "text-settings-accent" : ""}`} />
            Indexing
          </a>
          <a
            href={aiDataHref}
            aria-current={active === "ai-data" ? "page" : undefined}
            className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "ai-data" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}
          >
            <Sparkles aria-hidden="true" className={`h-3.5 w-3.5 ${active === "ai-data" ? "text-settings-accent" : ""}`} />
            AI &amp; Data
          </a>
        </div> : null}
        {showWorkspaceSettings ? <div className="hidden border-t border-settings-outline lg:block" /> : null}
        <div className="flex shrink-0 flex-col gap-1">
          <h2 className="px-2 pb-1 text-[12px] leading-4 font-semibold tracking-[0.1em] text-settings-muted">
            YOUR ACCOUNT
          </h2>
          <a
            href={profileHref}
            aria-current={active === "profile-preferences" ? "page" : undefined}
            className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "profile-preferences" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}
          >
            <UserRound aria-hidden="true" className={`h-3.5 w-3.5 ${active === "profile-preferences" ? "text-settings-accent" : ""}`} />
            Profile &amp; Preferences
          </a>
          <a
            href={securityHref}
            aria-current={active === "security" ? "page" : undefined}
            className={`settings-nav-link flex min-h-8 items-center gap-2 rounded-md border px-2 text-[12px] leading-4 font-medium ${active === "security" ? "border-settings-outline bg-settings-surface text-settings-ink" : "border-transparent text-settings-muted hover:bg-settings-hover"}`}
          >
            <Shield aria-hidden="true" className={`h-3.5 w-3.5 ${active === "security" ? "text-settings-accent" : ""}`} />
            Security
          </a>
        </div>
      </nav>
    </aside>
  );
}

export function SettingsContentLayout({
  previewHref,
  active = "general",
  workspaceId,
  showWorkspaceSettings = true,
  children,
}: {
  previewHref: string;
  active?: SettingsPageKey;
  workspaceId?: string;
  showWorkspaceSettings?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <SettingsSubnav previewHref={previewHref} active={active} workspaceId={workspaceId} showWorkspaceSettings={showWorkspaceSettings} />
      <main className="settings-scroll min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-6 lg:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
