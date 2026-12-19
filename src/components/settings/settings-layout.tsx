import type { ReactNode } from "react";
import {
  Activity,
  Code2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  UserRound,
} from "lucide-react";

const inertSettingsLinks = [
  { label: "GitHub", icon: Code2 },
  { label: "Members", icon: UserRound },
  { label: "Indexing", icon: Activity },
  { label: "AI & Data", icon: Sparkles },
  { label: "Profile & Preferences", icon: UserRound },
  { label: "Security", icon: Shield },
] as const;

export type SettingsPageKey = "general" | "ai-data" | "indexing";

export function SettingsSubnav({
  previewHref,
  active = "general",
  workspaceId,
}: {
  previewHref: string;
  active?: SettingsPageKey;
  workspaceId?: string;
}) {
  const links = {
    general: workspaceId ? `/dashboard/settings?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings",
    "ai-data": workspaceId ? `/dashboard/settings/ai-data?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings/ai-data",
    indexing: workspaceId ? `/dashboard/settings/indexing?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/settings/indexing",
  };
  const generalHref = previewHref.includes("/preview") ? "/dashboard/settings/preview" : links.general;
  const aiDataHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/ai-data" : links["ai-data"];
  const indexingHref = previewHref.includes("/preview") ? "/dashboard/settings/preview/indexing" : links.indexing;
  return (
    <aside className="settings-subnav w-full shrink-0 border-b border-settings-outline bg-settings-canvas px-4 py-2 lg:w-[220px] lg:border-r lg:border-b-0 lg:px-4 lg:py-6">
      <nav aria-label="Settings" className="flex gap-5 overflow-x-auto lg:flex-col lg:gap-6">
        <div className="flex shrink-0 flex-col gap-1">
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
          {inertSettingsLinks.slice(0, 2).map(({ label, icon: Icon }) => (
            <span
              key={label}
              aria-disabled="true"
              title="Coming soon"
              className="settings-nav-link flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 text-[12px] leading-4 font-medium text-settings-muted"
            >
              <Icon aria-hidden="true" className="h-3.5 w-3.5" />
              {label}
            </span>
          ))}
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
        </div>
        <div className="hidden border-t border-settings-outline lg:block" />
        <div className="flex shrink-0 flex-col gap-1">
          <h2 className="px-2 pb-1 text-[12px] leading-4 font-semibold tracking-[0.1em] text-settings-muted">
            YOUR ACCOUNT
          </h2>
          {inertSettingsLinks.slice(4).map(({ label, icon: Icon }) => (
            <span
              key={label}
              aria-disabled="true"
              title="Coming soon"
              className="settings-nav-link flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 text-[12px] leading-4 font-medium text-settings-muted"
            >
              <Icon aria-hidden="true" className="h-3.5 w-3.5" />
              {label}
            </span>
          ))}
        </div>
      </nav>
    </aside>
  );
}

export function SettingsContentLayout({
  previewHref,
  active = "general",
  workspaceId,
  children,
}: {
  previewHref: string;
  active?: SettingsPageKey;
  workspaceId?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <SettingsSubnav previewHref={previewHref} active={active} workspaceId={workspaceId} />
      <main className="settings-scroll min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-6 lg:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
