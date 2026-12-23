"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, GitCompare, GitFork } from "lucide-react";
import { DashboardHeader, type DashboardSearchRepository, type DashboardUser } from "@/components/dashboard/dashboard-header";
import { DashboardSidebar, type DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import type { ArchitectureCompareResult, } from "@/lib/services/architecture-service";

function layerDot(layer: string) {
  if (layer === "UI") return "bg-evo-layer-ui";
  if (layer === "API") return "bg-evo-layer-api";
  if (layer === "Service") return "bg-evo-layer-service";
  return "bg-evo-layer-data";
}

function ChangeLabel({ change }: { change: string }) {
  const color = change === "ADDED" ? "border-evo-success-border bg-evo-success-soft text-evo-success" : change === "REMOVED" ? "border-evo-danger-border bg-evo-danger-soft text-evo-danger" : change === "CHANGED" ? "border-evo-indigo-border bg-evo-accent-soft text-evo-accent" : "border-evo-outline bg-evo-neutral-soft text-evo-neutral-strong";
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${color}`}>{change.toLowerCase()}</span>;
}

export function ArchitectureCompareView({
  user,
  workspaces,
  workspace,
  repositories,
  selectedRepositoryId,
  comparison,
  fontClassName,
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  workspace: DashboardWorkspaceLink;
  repositories: readonly DashboardSearchRepository[];
  selectedRepositoryId: string;
  comparison: ArchitectureCompareResult;
  fontClassName: string;
}) {
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const selectedRepository = repositories.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const evolutionHref = `/dashboard/evolution?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(selectedRepositoryId)}&commit=${encodeURIComponent(comparison.head.sha)}`;

  return <div className={`dashboard-page flex h-dvh overflow-hidden bg-evo-canvas text-evo-text ${fontClassName}`}>
    <DashboardSidebar
      user={user}
      repositories={repositories}
      selectedRepository={selectedRepository}
      workspaces={workspaces}
      workspaceId={workspace.id}
      workspaceName={workspace.slug}
      activeItem="architecture"
      evolutionHref={evolutionHref}
      architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(selectedRepositoryId)}`}
      investigationsHref={`/dashboard/investigations?workspace=${encodeURIComponent(workspace.id)}${selectedRepository ? `&repo=${encodeURIComponent(selectedRepository.fullName)}` : ""}`}
      collapsed={collapsed}
      mobileOpen={mobileOpen}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
      onCloseMobile={() => setMobileOpen(false)}
      onSelectRepository={(repository) => { router.push(`/dashboard/architecture?workspace=${encodeURIComponent(workspace.id)}&repo=${encodeURIComponent(repository.id)}`); }}
      isDemoWorkspace={false}
    />
    <div className={`flex h-dvh min-w-0 flex-1 flex-col transition-[padding] duration-200 ${collapsed ? "lg:pl-16" : "lg:pl-[300px]"}`}>
      <DashboardHeader
        user={user}
        onOpenSearch={() => {}}
        workspaceName={workspace.slug}
        subBreadcrumb={selectedRepository?.fullName ?? "Architecture"}
        pageTitle="Compare revisions"
        compact
        compactSearch
        showAccountControls={false}
        searchLabel="Search is available in the Architecture workspace"
        mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-evo-secondary hover:bg-evo-neutral-soft lg:hidden"><GitFork aria-hidden="true" className="h-4 w-4" /></button>}
        rightUtilityExtra={<Link href={evolutionHref} className="inline-flex items-center gap-1 rounded-xl border border-evo-outline bg-white px-2 py-1 text-xs font-medium text-evo-text hover:bg-evo-neutral-soft"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Evolution</Link>}
      />
      <main className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-6">
        <div className="mx-auto max-w-[1600px] space-y-4">
          <section className="flex flex-wrap items-end justify-between gap-3">
            <div><p className="text-xs font-semibold uppercase tracking-[0.1em] text-evo-secondary">{selectedRepository?.fullName ?? "Repository"} · architecture snapshot comparison</p><h1 className="mt-1 font-headline text-2xl font-semibold tracking-[-0.02em]">Compare indexed revisions</h1><p className="mt-1 text-sm text-evo-secondary">Module structure and dependency edges are compared from stored architecture snapshots.</p></div>
            <div className="inline-flex items-center gap-2 rounded-xl border border-evo-outline bg-white px-3 py-2 font-rt-mono text-xs text-evo-secondary"><GitCompare aria-hidden="true" className="h-4 w-4 text-evo-accent" />{comparison.base.sha.slice(0, 7)} → {comparison.head.sha.slice(0, 7)}</div>
          </section>
          {comparison.status === "NOT_INDEXED" ? <section role="status" className="rounded-xl border border-evo-outline bg-white px-6 py-14 text-center"><h2 className="font-headline text-xl font-semibold">Not indexed at this revision</h2><p className="mx-auto mt-2 max-w-xl text-sm text-evo-secondary">Both revisions need stored Architecture snapshots before RepoTapestry can compare their module graphs. Index the missing revision and try again.</p><Link href={evolutionHref} className="mt-5 inline-flex rounded-xl bg-evo-accent px-4 py-2 text-sm font-medium text-white hover:bg-evo-accent-hover">Return to Evolution</Link></section> : <>
            <div className="grid gap-4 xl:grid-cols-2">
              {(["base", "head"] as const).map((side) => <section key={side} aria-labelledby={`compare-${side}`} className="overflow-hidden rounded-xl border border-evo-outline bg-white">
                <header className="flex items-center justify-between gap-3 border-b border-evo-outline bg-evo-neutral-soft px-4 py-3"><div><h2 id={`compare-${side}`} className="text-sm font-semibold">{side === "base" ? "Base revision" : "Head revision"}</h2><p className="mt-0.5 font-rt-mono text-xs text-evo-secondary">{comparison[side].branch ?? "branch unavailable"} · {comparison[side].sha}</p></div><span className="font-rt-mono text-xs text-evo-secondary">{comparison.modules.filter((module) => Boolean(module[side === "base" ? "before" : "after"])).length} modules</span></header>
                <div className="divide-y divide-evo-outline">{comparison.modules.filter((module) => module[side === "base" ? "before" : "after"]).map((module) => {
                  const node = side === "base" ? module.before! : module.after!;
                  return <article key={module.id} className="flex items-center justify-between gap-3 px-4 py-3"><div className="flex min-w-0 items-center gap-2"><span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${layerDot(node.layer)}`} /><div className="min-w-0"><h3 className="truncate text-sm font-medium">{node.name}</h3><p className="truncate font-rt-mono text-xs text-evo-secondary">{node.path} · {node.fileCount} {node.fileCount === 1 ? "file" : "files"} · {node.layer}</p></div></div><ChangeLabel change={module.change} /></article>;
                })}</div>
              </section>)}
            </div>
            <section className="overflow-hidden rounded-xl border border-evo-outline bg-white">
              <header className="flex items-center justify-between border-b border-evo-outline px-4 py-3"><div><h2 className="text-sm font-semibold">Dependency changes</h2><p className="mt-0.5 text-xs text-evo-secondary">Edges added or removed between the indexed module graphs.</p></div><span className="font-rt-mono text-xs text-evo-secondary">{comparison.dependencies.length}</span></header>
              {comparison.dependencies.length ? <ul className="divide-y divide-evo-outline">{comparison.dependencies.map((edge) => <li key={edge.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><span className="font-rt-mono text-xs text-evo-neutral-strong">{edge.from} → {edge.to} <span className="text-evo-secondary">· {edge.type.toLowerCase()}</span></span><ChangeLabel change={edge.change} /></li>)}</ul> : <p className="px-4 py-8 text-center text-sm text-evo-secondary">No dependency changes between these snapshots.</p>}
            </section>
          </>}
        </div>
      </main>
    </div>
  </div>;
}
