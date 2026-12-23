"use client";

import { useState, type ComponentType } from "react";
import Link from "next/link";
import {
  Blocks,
  ChevronDown,
  Code2,
  GitFork,
  History,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import type { LucideProps } from "lucide-react";
import { DashboardProfileMenu, type DashboardUser } from "@/components/dashboard/dashboard-header";

export interface DashboardWorkspaceLink {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
}

interface SidebarRepository {
  readonly id: string;
  readonly fullName: string;
}

function RepoTapestryMark() {
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] bg-[#1b1b24]">
      <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M5.5 6L9 12L12.5 6" stroke="#38bdf8" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="5.5" cy="5.5" r="2" fill="#38bdf8" />
        <circle cx="12.5" cy="5.5" r="2" fill="#a78bfa" />
        <circle cx="9" cy="12.5" r="2" fill="#2dd4bf" />
      </svg>
    </span>
  );
}

function SidebarItem({
  icon: Icon,
  label,
  href,
  active = false,
  collapsed,
  onClick,
}: {
  icon: ComponentType<LucideProps>;
  label: string;
  href?: string;
  active?: boolean;
  collapsed: boolean;
  onClick?: () => void;
}) {
  const className = `group relative flex min-h-[46px] w-full items-center gap-3 rounded-full px-3 text-left text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] ${collapsed ? "lg:justify-center lg:px-0" : ""} ${active ? "bg-white text-[#191925] shadow-[0_1px_3px_rgba(27,27,36,0.08)]" : "text-[#606076] hover:bg-[#e9e8f1] hover:text-[#242431]"}`;
  const contents = (
    <>
      {active ? <span aria-hidden="true" className="absolute bottom-3 left-2 top-3 w-1 rounded-full bg-[#3429d2]" /> : null}
      <Icon aria-hidden="true" className={`h-[17px] w-[17px] shrink-0 ${active ? "text-[#3029c9]" : "text-[#707087]"}`} />
      <span className={`truncate ${collapsed ? "lg:hidden" : ""}`}>{label}</span>
      {collapsed ? <span className="pointer-events-none absolute left-full z-50 ml-3 hidden whitespace-nowrap rounded-lg bg-[#22222f] px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 lg:block">{label}</span> : null}
    </>
  );

  if (href) {
    return <Link href={href} onClick={onClick} aria-current={active ? "page" : undefined} title={collapsed ? label : undefined} className={className}>{contents}</Link>;
  }
  return <button type="button" onClick={onClick} title={collapsed ? label : undefined} className={className}>{contents}</button>;
}

export function DashboardSidebar({
  user,
  repositories,
  selectedRepository,
  workspaces,
  collapsed,
  mobileOpen,
  architectureHref,
  onToggleCollapsed,
  onCloseMobile,
  onSelectRepository,
  activeItem = "overview",
  workspaceName = "acme-eng",
  workspaceId,
  isDemoWorkspace = true,
  settingsHref,
  settingsActive = false,
  evolutionHref,
  investigationsHref = "/dashboard/investigations",
  evolutionLayout = false,
  hideWorkspaceContext = false,
}: {
  user: DashboardUser;
  repositories: readonly SidebarRepository[];
  selectedRepository: SidebarRepository | null;
  workspaces: readonly DashboardWorkspaceLink[];
  collapsed: boolean;
  mobileOpen: boolean;
  architectureHref: string;
  onToggleCollapsed: () => void;
  onCloseMobile: () => void;
  onSelectRepository: (repository: SidebarRepository) => void;
  activeItem?: "overview" | "repositories" | "search" | "architecture" | "investigations" | "evolution" | "settings";
  workspaceName?: string;
  workspaceId?: string;
  isDemoWorkspace?: boolean;
  settingsHref?: string;
  settingsActive?: boolean;
  evolutionHref?: string;
  investigationsHref?: string;
  evolutionLayout?: boolean;
  hideWorkspaceContext?: boolean;
}) {
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [repositoryOpen, setRepositoryOpen] = useState(false);
  const resolvedSettingsHref = settingsHref ?? (workspaceId
    ? `/dashboard/settings?workspace=${encodeURIComponent(workspaceId)}`
    : "/dashboard/settings");

  return (
    <>
      {mobileOpen ? <button type="button" aria-label="Close navigation" onClick={onCloseMobile} className="fixed inset-0 z-40 bg-[#191925]/35 backdrop-blur-[1px] lg:hidden" /> : null}
      <aside className={`fixed inset-y-0 left-0 z-50 flex h-dvh flex-col border-r border-[#e1e0eb] bg-[#f0eff6] transition-[width,transform] duration-200 ease-out ${evolutionLayout ? (collapsed ? "lg:w-16" : "lg:w-[240px]") : (collapsed ? "lg:w-16" : "lg:w-[300px]")} ${evolutionLayout ? "w-[240px]" : "w-[300px]"} ${mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}`}>
        <div className={`flex h-[66px] shrink-0 items-center border-b border-[#e1e0eb] ${collapsed ? "justify-between px-6 lg:justify-center lg:px-0" : "justify-between px-6"}`}>
          <Link href="/dashboard" aria-label="RepoTapestry dashboard" title={collapsed ? "RepoTapestry" : undefined} className={`inline-flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] ${collapsed ? "lg:hidden" : ""}`}>
            <RepoTapestryMark />
            <span className={`truncate font-headline text-lg font-bold tracking-[-0.025em] text-[#1b1b24] ${collapsed ? "lg:hidden" : ""}`}>RepoTapestry</span>
          </Link>
          {collapsed ? <Link href="/dashboard" aria-label="RepoTapestry dashboard" title="RepoTapestry" className="hidden lg:inline-flex"><RepoTapestryMark /></Link> : null}
          <div className="flex items-center gap-1">
            <button type="button" onClick={onCloseMobile} aria-label="Close sidebar" className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#73738a] hover:bg-[#e6e5ee] lg:hidden"><X aria-hidden="true" className="h-4 w-4" /></button>
            <button type="button" onClick={onToggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} className={`hidden h-8 w-8 items-center justify-center rounded-lg text-[#73738a] transition-colors hover:bg-[#e6e5ee] hover:text-[#30303d] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] lg:inline-flex ${collapsed ? "lg:ml-0" : ""}`}>
              {collapsed ? <PanelLeftOpen aria-hidden="true" className="h-4 w-4" /> : <PanelLeftClose aria-hidden="true" className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-5 ${collapsed ? "px-3 lg:px-2" : "px-5"}`}>
          {!hideWorkspaceContext ? <div className="relative">
            <button type="button" aria-expanded={workspaceOpen} onClick={() => setWorkspaceOpen((current) => !current)} title={collapsed ? `${workspaceName}${isDemoWorkspace ? " · Demo workspace" : ""}` : undefined} className={`flex min-h-[46px] w-full items-center gap-3 rounded-2xl border border-[#e1e0eb] bg-white px-2.5 text-left transition-colors hover:border-[#cbc9dc] hover:bg-[#fff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] ${collapsed ? "lg:justify-center lg:px-0" : ""}`}>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#262633] text-xs font-semibold text-white">{workspaceName.slice(0, 1).toUpperCase() || "W"}</span>
              <span className={`min-w-0 flex-1 truncate text-sm font-semibold text-[#22222f] ${collapsed ? "lg:hidden" : ""}`}>{workspaceName}</span>{isDemoWorkspace ? <span className={`rounded-full bg-[#f1f0f7] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#6d6c82] ${collapsed ? "lg:hidden" : ""}`}>Demo</span> : null}<ChevronDown aria-hidden="true" className={`h-4 w-4 text-[#73738a] ${collapsed ? "lg:hidden" : ""}`} />
            </button>
            {workspaceOpen ? <div className={`absolute top-full z-40 mt-2 w-[260px] rounded-xl border border-[#e1e0eb] bg-white p-2 shadow-[0_18px_44px_-18px_rgba(29,29,52,0.25)] ${collapsed ? "left-0 lg:left-full lg:ml-2" : "left-0"}`}>
              <div className="px-3 py-2"><p className="text-xs font-semibold text-[#282835]">{workspaceName}{isDemoWorkspace ? <span className="ml-1 rounded bg-[#f1f0f7] px-1.5 py-0.5 text-[9px] uppercase text-[#76758a]">Demo</span> : null}</p><p className="mt-1 text-[11px] leading-4 text-[#77778c]">{isDemoWorkspace ? "This overview uses a local sample workspace." : "Choose a workspace to view its repositories."}</p></div>
              {workspaces.length ? <div className="my-1 border-t border-[#eeedf4] pt-1">{workspaces.map((workspace) => <Link key={workspace.id} href={`/dashboard?workspace=${encodeURIComponent(workspace.id)}`} onClick={() => { setWorkspaceOpen(false); onCloseMobile(); }} aria-current={workspace.id === workspaceId ? "page" : undefined} className={`block truncate rounded-lg px-3 py-2 text-sm hover:bg-[#f6f5fa] ${workspace.id === workspaceId ? "bg-[#f2f1ff] font-medium text-[#3029c9]" : "text-[#454555]"}`}>{workspace.name}<span className="ml-1 text-xs text-[#8a899c]">· {workspace.role.toLowerCase()}</span></Link>)}</div> : null}
              <Link href="/workspaces" onClick={() => { setWorkspaceOpen(false); onCloseMobile(); }} className="mt-1 flex items-center gap-2 rounded-lg border-t border-[#eeedf4] px-3 py-2.5 text-xs font-medium text-[#3029c9] hover:bg-[#f8f7fc]"><Blocks aria-hidden="true" className="h-3.5 w-3.5" />Manage workspaces</Link>
            </div> : null}
          </div> : null}

          <nav aria-label="Main navigation" className={`mt-5 space-y-1 ${collapsed ? "lg:space-y-2" : ""}`}>
            <SidebarItem icon={LayoutDashboard} label="Overview" href="/dashboard" active={activeItem === "overview"} collapsed={collapsed} />
            <SidebarItem icon={GitFork} label="Repositories" href={workspaceId ? `/dashboard/repositories?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/repositories"} active={activeItem === "repositories"} collapsed={collapsed} onClick={onCloseMobile} />
            <SidebarItem icon={Search} label="Code search" href={workspaceId ? `/dashboard/search?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/search"} active={activeItem === "search"} collapsed={collapsed} onClick={onCloseMobile} />
          </nav>

          {!hideWorkspaceContext ? <div className={`my-5 border-t border-[#dfdeea] ${collapsed ? "lg:mx-1" : ""}`} /> : null}
          {!hideWorkspaceContext ? <>
          <p className={`mb-2 px-2 text-[11px] font-semibold uppercase tracking-[0.11em] text-[#77768c] ${collapsed ? "lg:hidden" : ""}`}>Current repository</p>
          <div className="relative">
            <button type="button" aria-expanded={repositoryOpen} onClick={() => setRepositoryOpen((current) => !current)} title={collapsed ? `Current repository: ${selectedRepository?.fullName ?? "none"}` : undefined} className={`flex min-h-[42px] w-full items-center gap-2 rounded-xl border border-[#e1e0eb] bg-white px-2.5 text-left transition-colors hover:border-[#cbc9dc] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] ${collapsed ? "lg:justify-center lg:px-0" : ""}`}>
              <Code2 aria-hidden="true" className="h-4 w-4 shrink-0 text-[#454555]" />
              <span className={`min-w-0 flex-1 truncate text-xs font-medium text-[#272735] ${collapsed ? "lg:hidden" : ""}`}>{selectedRepository?.fullName ?? "No repository selected"}</span><ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-[#73738a] ${collapsed ? "lg:hidden" : ""}`} />
            </button>
            {repositoryOpen ? <div className={`absolute top-full z-40 mt-2 w-[280px] rounded-xl border border-[#e1e0eb] bg-white p-2 shadow-[0_18px_44px_-18px_rgba(29,29,52,0.25)] ${collapsed ? "left-0 lg:left-full lg:ml-2" : "left-0"}`}>
              <p className="px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#818095]">Choose {isDemoWorkspace ? "demo " : ""}repository</p>
              {repositories.map((repository) => <button key={repository.id} type="button" onClick={() => { onSelectRepository(repository); setRepositoryOpen(false); onCloseMobile(); }} className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors hover:bg-[#f5f4fa] ${selectedRepository?.id === repository.id ? "bg-[#f2f1ff] text-[#3029c9]" : "text-[#454555]"}`}><GitFork aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{repository.fullName}</span>{selectedRepository?.id === repository.id ? <span className="ml-auto text-[10px] font-medium">Active</span> : null}</button>)}
              {!repositories.length ? <p className="px-3 pb-2 text-xs text-[#77778c]">No repositories in this workspace.</p> : null}
            </div> : null}
          </div>

          <nav aria-label="Repository navigation" className={`mt-3 space-y-1 ${collapsed ? "lg:space-y-2" : ""}`}>
            <SidebarItem icon={Blocks} label="Architecture" href={architectureHref} active={activeItem === "architecture"} collapsed={collapsed} onClick={onCloseMobile} />
            <SidebarItem icon={Sparkles} label="AI investigations" href={investigationsHref} active={activeItem === "investigations"} collapsed={collapsed} onClick={onCloseMobile} />
            <SidebarItem
              icon={History}
              label="Repository evolution"
              href={evolutionHref ?? (workspaceId ? `/dashboard/evolution?workspace=${encodeURIComponent(workspaceId)}${selectedRepository ? `&repo=${encodeURIComponent(selectedRepository.id)}` : ""}` : "/dashboard/evolution")}
              active={activeItem === "evolution"}
              collapsed={collapsed}
              onClick={onCloseMobile}
            />
          </nav>
          </> : null}
        </div>

        <div className={`shrink-0 border-t border-[#dfdeea] py-4 ${collapsed ? "px-3 lg:px-2" : "px-5"}`}>
          <SidebarItem icon={Settings2} label="Settings" href={resolvedSettingsHref} active={settingsActive} collapsed={collapsed} onClick={onCloseMobile} />
          <div className={`mt-3 ${collapsed ? "lg:flex lg:justify-center" : ""}`}>
            <DashboardProfileMenu user={user} placement="above" collapsed={collapsed} />
          </div>
        </div>
      </aside>
    </>
  );
}
