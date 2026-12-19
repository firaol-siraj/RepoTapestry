"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, ChevronDown, Menu } from "lucide-react";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchSelection,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import { DashboardSidebar, type DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { SettingsActionModal, SettingsBanner, SettingsToast, SettingsToggle } from "@/components/settings/settings-primitives";
import { SettingsContentLayout } from "@/components/settings/settings-layout";
import { INDEXING_BUILT_IN_DEFAULTS, validateWorkspaceExclusionPatterns } from "@/lib/indexing/file-exclusions";
import type { IndexingSettingsData } from "@/lib/settings/indexing-fixture";
import { useSettingsFormState } from "@/lib/settings/use-settings-form-state";
import { can } from "@/lib/settings/permissions";
import { indexingFailureBanner } from "@/lib/settings/indexing-copy";

type Draft = IndexingSettingsData["settings"];

function sameDraft(left: Draft, right: Draft): boolean {
  return left.autoIndexOnNewCommit === right.autoIndexOnNewCommit &&
    left.skipBuiltIns === right.skipBuiltIns &&
    left.exclusionPatterns === right.exclusionPatterns &&
    left.historyRetentionDays === right.historyRetentionDays;
}

function errorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload && payload.error && typeof payload.error === "object" && "message" in payload.error && typeof payload.error.message === "string") return payload.error.message;
  return fallback;
}

export function SettingsIndexingPage({
  data,
  mode = "preview",
  viewer,
  workspaces = [],
}: {
  data: IndexingSettingsData;
  mode?: "preview" | "live";
  viewer?: DashboardUser;
  workspaces?: readonly DashboardWorkspaceLink[];
}) {
  const router = useRouter();
  const form = useSettingsFormState<Draft>(data.settings, sameDraft);
  const [version, setVersion] = useState(data.workspace.updatedAt);
  const [saving, setSaving] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [showBuiltIns, setShowBuiltIns] = useState(false);
  const [patternError, setPatternError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [collapsed, setCollapsed] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [retentionConfirmOpen, setRetentionConfirmOpen] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState(data.status);
  const [settingsData, setSettingsData] = useState(data);
  const canEdit = can(data.workspace.role, "EDIT_SETTINGS");
  const canReindex = can(data.workspace.role, "INDEX_REPOSITORIES");
  const user = viewer ?? { name: "Maya Lin", email: "maya@acme.dev" };
  const dashboardRepositories = settingsData.repositories.items;
  const selectedRepository = dashboardRepositories[0] ?? null;
  const workspaceLinks = workspaces.length ? workspaces : [{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role: data.workspace.role }];
  const workspaceQuery = `?workspace=${encodeURIComponent(data.workspace.id)}`;
  const settingsHref = mode === "preview" ? "/dashboard/settings/preview/indexing" : `/dashboard/settings/indexing${workspaceQuery}`;
  const patternErrorId = "workspace-exclusion-patterns-error";
  const indexApi = `/api/workspaces/${encodeURIComponent(data.workspace.id)}/settings/indexing`;
  const failureMessage = indexingFailureBanner(settingsData.repositories.failedNames);
  const builtInLines = useMemo(() => [
    ["Directories", INDEXING_BUILT_IN_DEFAULTS.ignoredDirectories.join(", ")],
    ["Lockfiles", INDEXING_BUILT_IN_DEFAULTS.lockfileNames.join(", ")],
    ["Binary extensions", INDEXING_BUILT_IN_DEFAULTS.binaryExtensions.join(", ")],
    ["Minified / generated", INDEXING_BUILT_IN_DEFAULTS.minifiedSuffixes.join(", ")],
    ["Text file limit", `${Math.floor(INDEXING_BUILT_IN_DEFAULTS.maxTextFileBytes / 1024)} KB maximum`],
    ["Always excluded secret paths", `${INDEXING_BUILT_IN_DEFAULTS.alwaysExcludedSensitivePaths.directories.join(", ")}; ${INDEXING_BUILT_IN_DEFAULTS.alwaysExcludedSensitivePaths.filenamePatterns.join(", ")}; ${INDEXING_BUILT_IN_DEFAULTS.alwaysExcludedSensitivePaths.extensions.join(", ")}`],
  ], []);

  useEffect(() => {
    document.title = `${data.workspace.name} · Indexing Settings | RepoTapestry`;
  }, [data.workspace.name]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!form.dirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [form.dirty]);

  const refreshSettingsStatus = useCallback(async () => {
    if (mode !== "live") return;
    try {
      const response = await fetch(indexApi, { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json() as { settings: IndexingSettingsData };
      setSettingsData(payload.settings);
      setStatus(payload.settings.status);
    } catch {
      // Status refresh is best-effort; the main page remains usable.
    }
  }, [indexApi, mode]);

  useEffect(() => {
    if (!status.reindex?.inProgress) return;
    const timer = window.setInterval(() => void refreshSettingsStatus(), 2500);
    return () => window.clearInterval(timer);
  }, [refreshSettingsStatus, status.reindex?.inProgress]);

  function handleSearchChoose(selection: DashboardSearchSelection) {
    if (selection.question) router.push(`/dashboard/investigations?workspace=${encodeURIComponent(data.workspace.id)}&repo=${encodeURIComponent(selection.repositoryId)}&q=${encodeURIComponent(selection.question)}`);
  }

  async function persistDraft(nextDraft: Draft) {
    if (!canEdit || saving) return;
    const validation = validateWorkspaceExclusionPatterns(nextDraft.exclusionPatterns);
    if (validation) {
      setPatternError(`Line ${validation.line}: ${validation.reason}`);
      setToast("Fix the exclusion pattern error before saving.");
      return;
    }
    setPatternError(null);
    const changedPatterns = form.saved.exclusionPatterns !== nextDraft.exclusionPatterns || form.saved.skipBuiltIns !== nextDraft.skipBuiltIns;
    if (mode === "preview") {
      form.markSaved(nextDraft);
      setToast(changedPatterns ? "Saved. Re-index to apply to existing repositories." : "Indexing settings saved in this preview.");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch(indexApi, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...nextDraft, version }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to save indexing settings."));
      const result = payload as { settings: Draft; updatedAt: string };
      form.markSaved(result.settings);
      setVersion(result.updatedAt);
      setToast(changedPatterns ? "Saved. Re-index to apply to existing repositories." : "Indexing settings saved.");
      router.refresh();
      await refreshSettingsStatus();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to save indexing settings.");
    } finally {
      setSaving(false);
    }
  }

  function saveChanges() {
    if (!canEdit || !form.dirty || saving) return;
    const validation = validateWorkspaceExclusionPatterns(form.draft.exclusionPatterns);
    if (validation) {
      setPatternError(`Line ${validation.line}: ${validation.reason}`);
      return;
    }
    if (form.draft.historyRetentionDays < form.saved.historyRetentionDays) {
      setPendingDraft(form.draft);
      setRetentionConfirmOpen(true);
      return;
    }
    void persistDraft(form.draft);
  }

  useEffect(() => {
    const onSaveShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      saveChanges();
    };
    window.addEventListener("keydown", onSaveShortcut);
    return () => window.removeEventListener("keydown", onSaveShortcut);
  });

  async function enqueueReindex() {
    if (!canReindex || reindexing || status.reindex?.inProgress) return;
    setReindexing(true);
    if (mode === "preview") {
      const total = settingsData.repositories.defaultsCount;
      setStatus({ reindex: total > 0 ? { batchId: "preview-reindex", total, completed: 0, failed: 0, inProgress: total } : null });
      setToast("Re-index request queued in this preview.");
      setReindexing(false);
      return;
    }
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(data.workspace.id)}/reindex`, { method: "POST" });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to queue re-indexing."));
      const result = payload as { queuedCount: number; activeCount: number };
      setToast(result.queuedCount > 0 ? `Re-indexing ${result.queuedCount} ${result.queuedCount === 1 ? "repository" : "repositories"}.` : result.activeCount ? "A re-index is already in progress." : "No repositories use workspace defaults.");
      await refreshSettingsStatus();
      router.refresh();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to queue re-indexing.");
    } finally {
      setReindexing(false);
    }
  }

  function updateDraft<K extends keyof Draft>(key: K, value: Draft[K]) {
    form.setDraft((current) => ({ ...current, [key]: value }));
  }

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink" onClickCapture={(event) => {
      if (!form.dirty || !(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[href]");
      if (anchor && !window.confirm("You have unsaved changes. Leave this page and discard them?")) event.preventDefault();
    }}>
      <DashboardSidebar
        user={user} repositories={dashboardRepositories} selectedRepository={selectedRepository} workspaces={workspaceLinks}
        collapsed={collapsed} mobileOpen={mobileOpen}
        architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(data.workspace.id)}`}
        onToggleCollapsed={() => setCollapsed((value) => !value)} onCloseMobile={() => setMobileOpen(false)}
        onSelectRepository={() => undefined} activeItem="settings" settingsActive settingsHref={settingsHref}
        workspaceName={data.workspace.slug} workspaceId={data.workspace.id} isDemoWorkspace={false} evolutionLayout
      />
      <div className={`settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 ${collapsed ? "lg:ml-16" : "lg:ml-[240px]"}`}>
        <DashboardHeader
          user={user} onOpenSearch={() => setShowSearch(true)}
          mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-settings-muted hover:bg-settings-prefix focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-settings-accent lg:hidden"><Menu aria-hidden="true" className="h-5 w-5" /></button>}
          workspaceName={data.workspace.slug} subBreadcrumb="Settings" pageTitle="Indexing" compact compactSearch showAccountControls={false}
        />
        <SettingsContentLayout previewHref={settingsHref} active="indexing" workspaceId={data.workspace.id}>
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6">
            <header className="flex flex-col gap-1 border-b border-settings-outline pb-4">
              <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">Indexing</h1>
              <p className="text-[15px] leading-[22px] text-settings-muted">Default branch tracking, file exclusions and history retention for {data.workspace.name}.</p>
            </header>

            {!canEdit ? <p className="rounded-md bg-settings-prefix px-3 py-2 text-[13px] leading-[18px] text-settings-muted">Only owners and admins can change these settings.</p> : null}

            {failureMessage ? <SettingsBanner tone="amber" action={<a href={`/dashboard/repositories?workspace=${encodeURIComponent(data.workspace.id)}`} className="whitespace-nowrap text-[12px] leading-4 font-medium underline">View in Repositories</a>}>
              <span aria-label={failureMessage}>{settingsData.repositories.failedCount} {settingsData.repositories.failedCount === 1 ? "repository failed its last indexing run" : "repositories failed their last indexing run"} (<code className="font-rt-mono text-[12px] leading-4">{settingsData.repositories.failedNames.slice(0, 3).join(", ")}{settingsData.repositories.failedNames.length > 3 ? `, +${settingsData.repositories.failedNames.length - 3} more` : ""}</code>).</span>
            </SettingsBanner> : null}

            {status.reindex?.inProgress ? <SettingsBanner tone="indigo" action={<span className="whitespace-nowrap text-[12px] leading-4 font-medium tabular-nums">{status.reindex.completed} done</span>}>
              Re-indexing {status.reindex.total} {status.reindex.total === 1 ? "repository" : "repositories"}…
            </SettingsBanner> : null}

            <section aria-labelledby="branch-sync-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="branch-sync-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">Branch &amp; sync</h2>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-[200px_1fr] sm:gap-4">
                <span className="text-[14px] leading-5 font-medium">Tracked branch</span>
                <div className="flex flex-col gap-1 text-[13px] leading-[18px] text-settings-muted">
                  <p className="text-settings-ink">GitHub default branch (<code className="font-rt-mono text-[12px] leading-4">main</code>, <code className="font-rt-mono text-[12px] leading-4">master</code>, etc.)</p>
                  <p>GitHub supplies a default branch for each repository. An existing stored branch override takes precedence during indexing.</p>
                </div>
              </div>
              <div className="border-t border-settings-outline pt-2">
                <SettingsToggle label="Automatic indexing on new commits" description="Scheduled maintenance checks for new commits on the tracked branch using the assigned GitHub OAuth account. GitHub API limits apply." checked={form.draft.autoIndexOnNewCommit} disabled={!canEdit || saving} onChange={(value) => updateDraft("autoIndexOnNewCommit", value)} />
                {settingsData.repositories.unassignedSyncCount > 0 ? <p className="ml-0 mt-2 max-w-[512px] text-[13px] leading-[18px] text-settings-muted">{settingsData.repositories.unassignedSyncCount} {settingsData.repositories.unassignedSyncCount === 1 ? "repository has" : "repositories have"} no sync account assigned. Existing repositories remain unchecked until an owner or admin manually indexes them.</p> : null}
              </div>
            </section>

            <section aria-labelledby="exclusion-rules-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="exclusion-rules-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">Exclusion rules</h2>
              <div>
                <SettingsToggle label="Skip binaries, dependencies and generated files" description={`Skips binary files, lockfiles, ignored build and vendor paths, minified files, and text files larger than ${Math.floor(INDEXING_BUILT_IN_DEFAULTS.maxTextFileBytes / 1024)} KB.`} checked={form.draft.skipBuiltIns} disabled={!canEdit || saving} onChange={(value) => updateDraft("skipBuiltIns", value)} />
                <button type="button" aria-expanded={showBuiltIns} aria-controls="indexing-built-in-defaults" onClick={() => setShowBuiltIns((value) => !value)} className="mt-2 text-left text-[12px] leading-4 font-medium text-settings-accent hover:underline">{showBuiltIns ? "Hide built-in defaults" : "View built-in defaults"}</button>
                <div id="indexing-built-in-defaults" aria-hidden={!showBuiltIns} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${showBuiltIns ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                  <div className="overflow-hidden">
                    {showBuiltIns ? <div className="mt-3 rounded-md border border-settings-outline bg-settings-surface p-4">
                      <h3 className="pb-1 text-[12px] leading-4 font-medium text-settings-ink">Built-in defaults</h3>
                      <dl className="flex flex-col gap-2 font-rt-mono text-[12px] leading-4 text-settings-muted">
                        {builtInLines.map(([label, value]) => <div key={label}><dt className="font-medium text-settings-ink">{label}</dt><dd className="break-words">{value}</dd></div>)}
                        <p>Secret-looking paths are always excluded, even when this toggle is off. Workspace patterns cannot include them again.</p>
                      </dl>
                    </div> : null}
                  </div>
                </div>
              </div>
              <div className="border-t border-settings-outline pt-2">
                <div className="mb-1 flex items-baseline justify-between gap-4">
                  <label htmlFor="workspace-exclusion-patterns" className="text-[14px] leading-5 font-medium">Workspace exclusion patterns</label>
                  <span className="font-rt-mono text-[12px] leading-4 text-settings-muted">.gitignore syntax</span>
                </div>
                <textarea
                  id="workspace-exclusion-patterns"
                  rows={5}
                  value={form.draft.exclusionPatterns}
                  disabled={!canEdit || saving}
                  aria-invalid={Boolean(patternError)}
                  aria-describedby={patternError ? patternErrorId : "workspace-exclusion-patterns-help"}
                  onChange={(event) => { updateDraft("exclusionPatterns", event.target.value); if (patternError) setPatternError(null); }}
                  onBlur={() => {
                    const error = validateWorkspaceExclusionPatterns(form.draft.exclusionPatterns);
                    setPatternError(error ? `Line ${error.line}: ${error.reason}` : null);
                  }}
                  className={`settings-input min-h-[120px] w-full resize-y rounded-md border bg-settings-surface p-2 font-rt-mono text-[12px] leading-[18px] text-settings-ink focus-visible:outline-none focus-visible:ring-1 ${patternError ? "border-settings-danger focus-visible:border-settings-danger focus-visible:ring-settings-danger" : "border-settings-outline focus-visible:border-settings-accent focus-visible:ring-settings-accent"} disabled:cursor-not-allowed disabled:opacity-60`}
                />
                {patternError ? <p id={patternErrorId} role="alert" className="mt-1 text-[13px] leading-[18px] text-settings-danger">{patternError}</p> : <p id="workspace-exclusion-patterns-help" className="mt-1 text-[13px] leading-[18px] text-settings-muted">Applied across all repositories using workspace defaults. One glob pattern per line; use <code className="font-rt-mono text-[12px] leading-4">*</code>, <code className="font-rt-mono text-[12px] leading-4">**</code>, or <code className="font-rt-mono text-[12px] leading-4">#</code> for comments.</p>}
              </div>
            </section>

            <section aria-labelledby="retention-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="retention-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">History &amp; retention</h2>
              <div className="grid grid-cols-1 items-start gap-1 sm:grid-cols-[200px_1fr] sm:gap-4">
                <label htmlFor="history-retention" className="pt-1 text-[14px] leading-5 font-medium">Graph and revision history</label>
                <div className="flex flex-col gap-1">
                  <div className="relative w-full sm:w-56">
                    <select id="history-retention" value={form.draft.historyRetentionDays} disabled={!canEdit || saving} onChange={(event) => updateDraft("historyRetentionDays", Number(event.target.value) as Draft["historyRetentionDays"])} className="settings-input w-full appearance-none rounded-md border border-settings-outline bg-settings-surface py-1 pr-8 pl-2 text-[13px] leading-[18px] text-settings-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-settings-accent disabled:cursor-not-allowed disabled:opacity-60">
                      <option value={30}>30 days</option><option value={90}>90 days (Recommended)</option><option value={180}>180 days</option><option value={365}>1 year</option>
                    </select><ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 h-4 w-4 -translate-y-1/2 text-settings-muted" />
                  </div>
                  <p className="text-[13px] leading-[18px] text-settings-muted">Controls how long commit-level graph snapshots and evolution diffs are kept. Current HEAD indexes and saved AI investigations with their cited code snapshots are always preserved.</p>
                </div>
              </div>
            </section>

            <section aria-labelledby="repository-overrides-heading" className="flex flex-col gap-4 pb-8">
              <h2 id="repository-overrides-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">Repository overrides</h2>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1">
                  <p className="text-[13px] leading-[18px] tabular-nums text-settings-ink">{settingsData.repositories.readableCount === 0 ? "No repositories you can currently read are available to summarize." : settingsData.repositories.defaultsCount === settingsData.repositories.readableCount ? `All ${settingsData.repositories.readableCount} repositories you can read use workspace defaults.` : <>{settingsData.repositories.defaultsCount} {settingsData.repositories.defaultsCount === 1 ? "repository uses" : "repositories use"} workspace defaults · {settingsData.repositories.customNames.length} {settingsData.repositories.customNames.length === 1 ? "uses" : "use"} custom settings</>}</p>
                  {settingsData.repositories.customNames.length > 0 ? <p className="text-[13px] leading-[18px] text-settings-muted">Custom settings (<code className="font-rt-mono text-[12px] leading-4">{settingsData.repositories.customNames.join(", ")}</code>) are not overwritten by workspace changes.</p> : null}
                </div>
                <a href={`/dashboard/repositories?workspace=${encodeURIComponent(data.workspace.id)}`} className="shrink-0 text-[12px] leading-4 font-medium text-settings-accent hover:underline">Manage in Repositories</a>
              </div>
              <footer className="flex flex-col gap-3 border-t border-settings-outline pt-4 sm:flex-row sm:items-center sm:justify-between">
                <button type="button" disabled={!canReindex || reindexing || Boolean(status.reindex?.inProgress) || settingsData.repositories.defaultsCount === 0} title={!canReindex ? "Only owners and admins can re-index repositories." : undefined} onClick={() => void enqueueReindex()} className="settings-action inline-flex items-center justify-center gap-2 rounded-md border border-settings-outline bg-settings-surface px-4 py-2 text-[12px] leading-4 font-medium text-settings-ink hover:bg-settings-hover disabled:cursor-not-allowed disabled:opacity-45">
                  <Activity aria-hidden="true" className="h-3.5 w-3.5" />{reindexing || status.reindex?.inProgress ? "Re-indexing…" : "Re-index repositories using defaults"}
                </button>
                <div className="flex items-center justify-between gap-3 sm:justify-end">
                  <span aria-live="polite" className="text-[13px] leading-[18px] text-settings-muted">{saving ? "Saving…" : form.dirty ? "Unsaved changes" : "All changes saved"}</span>
                  {form.dirty ? <button type="button" disabled={!canEdit || saving} onClick={() => { form.resetDraft(); setPatternError(null); }} className="settings-action rounded-md border border-settings-outline bg-settings-surface px-4 py-2 text-[12px] leading-4 font-medium text-settings-ink disabled:opacity-45">Cancel</button> : null}
                  <button type="button" disabled={!canEdit || !form.dirty || saving || Boolean(patternError)} onClick={saveChanges} className="settings-action rounded-md border border-transparent bg-settings-bg-accent px-4 py-2 text-[12px] leading-4 font-medium text-white disabled:cursor-not-allowed disabled:opacity-45">{saving ? "Saving…" : "Save changes"}</button>
                </div>
              </footer>
            </section>
          </div>
        </SettingsContentLayout>
      </div>

      <DashboardSearchDialog open={showSearch} onClose={() => setShowSearch(false)} onChoose={handleSearchChoose} repositoryResults={dashboardRepositories.map((repository) => ({ id: repository.id, owner: repository.fullName.split("/")[0] ?? "", name: repository.fullName.split("/")[1] ?? repository.fullName, fullName: repository.fullName, branch: "main", commit: null, files: null }))} settingsHref={settingsHref} />
      <SettingsActionModal open={retentionConfirmOpen} title="Reduce history retention?" onClose={() => { setRetentionConfirmOpen(false); setPendingDraft(null); }} footer={<>
        <button type="button" onClick={() => { setRetentionConfirmOpen(false); setPendingDraft(null); }} className="settings-action rounded-md border border-settings-outline bg-settings-surface px-4 py-1 text-[12px] leading-4 font-medium text-settings-ink">Cancel</button>
        <button type="button" disabled={!pendingDraft || saving} onClick={() => { if (pendingDraft) void persistDraft(pendingDraft); setRetentionConfirmOpen(false); setPendingDraft(null); }} className="settings-action rounded-md border border-settings-accent bg-settings-bg-accent px-4 py-1 text-[12px] leading-4 font-medium text-white disabled:opacity-45">Confirm and save</button>
      </>}>
        <p className="text-[13px] leading-[18px] text-settings-muted">Snapshots older than {pendingDraft?.historyRetentionDays ?? form.draft.historyRetentionDays} days will be permanently deleted by the scheduled retention task. Current indexes and saved investigations are kept.</p>
      </SettingsActionModal>
      <SettingsToast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
