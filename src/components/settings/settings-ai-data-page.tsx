"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Menu } from "lucide-react";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchSelection,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import { DashboardSidebar, type DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { SettingsActionModal, SettingsBanner, SettingsConfirmByTyping, SettingsDefinitionList, SettingsDefinitionRow, SettingsToast, SettingsToggle } from "@/components/settings/settings-primitives";
import { SettingsContentLayout } from "@/components/settings/settings-layout";
import { MAX_INDEXED_TEXT_FILE_BYTES } from "@/lib/indexing/file-exclusions";
import { providerTermsCopy, savedInvestigationDeleteCopy } from "@/lib/settings/ai-data-copy";
import { can } from "@/lib/settings/permissions";
import type { AIDataSettingsData } from "@/lib/settings/ai-data-fixture";

function errorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload && payload.error && typeof payload.error === "object" && "message" in payload.error && typeof payload.error.message === "string") {
    return payload.error.message;
  }
  return fallback;
}

export function SettingsAIDataPage({
  data,
  mode = "preview",
  viewer,
  workspaces = [],
  repositories = [],
}: {
  data: AIDataSettingsData;
  mode?: "preview" | "live";
  viewer?: DashboardUser;
  workspaces?: readonly DashboardWorkspaceLink[];
  repositories?: readonly { id: string; fullName: string }[];
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(data.aiInvestigationsEnabled);
  const [version, setVersion] = useState(data.workspace.updatedAt);
  const [savedCount, setSavedCount] = useState(data.savedInvestigationCount);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [collapsed, setCollapsed] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const canEdit = can(data.workspace.role, "EDIT_SETTINGS");
  const canDelete = can(data.workspace.role, "DELETE_SAVED_INVESTIGATIONS");
  const user = viewer ?? { name: "Maya Lin", email: "maya@acme.dev" };
  const selectedRepository = repositories[0] ?? null;
  const terms = providerTermsCopy(data.provider.name, data.provider.termsVerified, data.provider.configured);
  const indexedTextLimitLabel = `${Math.floor(MAX_INDEXED_TEXT_FILE_BYTES / 1024)} KB`;
  const workspaceQuery = `?workspace=${encodeURIComponent(data.workspace.id)}`;
  const settingsHref = mode === "preview" ? "/dashboard/settings/preview/ai-data" : `/dashboard/settings/ai-data${workspaceQuery}`;
  const workspaceLinks = workspaces.length ? workspaces : [{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role: data.workspace.role }];
  const searchRepositories = repositories.map((repository) => ({
    id: repository.id,
    owner: repository.fullName.split("/")[0] ?? "",
    name: repository.fullName.split("/")[1] ?? repository.fullName,
    fullName: repository.fullName,
    branch: "main",
    commit: null,
    files: null,
  }));

  useEffect(() => {
    document.title = `${data.workspace.name} · AI & Data Settings | RepoTapestry`;
  }, [data.workspace.name]);

  function handleSearchChoose(selection: DashboardSearchSelection) {
    if (selection.question) {
      router.push(`/dashboard/investigations?workspace=${encodeURIComponent(data.workspace.id)}&repo=${encodeURIComponent(selection.repositoryId)}&q=${encodeURIComponent(selection.question)}`);
    }
  }

  async function handleToggle(nextValue: boolean) {
    if (!canEdit || saving) return;
    const previousValue = enabled;
    setEnabled(nextValue);
    if (mode === "preview") {
      setToast(nextValue ? "AI Investigations enabled in this preview" : "AI Investigations paused in this preview");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(data.workspace.id)}/settings/ai-data`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextValue, version }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to update AI Investigations settings."));
      const result = (payload as { settings: { enabled: boolean; updatedAt: string } }).settings;
      setEnabled(result.enabled);
      setVersion(result.updatedAt);
      setToast(result.enabled ? "AI Investigations enabled" : "AI Investigations paused");
      router.refresh();
    } catch (error) {
      setEnabled(previousValue);
      setToast(error instanceof Error ? error.message : "Unable to update AI Investigations settings.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!canDelete || deleteText !== data.workspace.slug || deleting) return;
    if (mode === "preview") {
      const count = savedCount;
      setSavedCount(0);
      setDeleteOpen(false);
      setDeleteText("");
      setToast(`Deleted ${count} saved ${count === 1 ? "investigation" : "investigations"} in this preview`);
      return;
    }
    setDeleting(true);
    setDeleteError("");
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(data.workspace.id)}/investigations`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: deleteText }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to delete saved investigations."));
      const count = (payload as { deletedCount: number }).deletedCount;
      setSavedCount(Math.max(0, savedCount - count));
      setDeleteOpen(false);
      setDeleteText("");
      setToast(`Deleted ${count} saved ${count === 1 ? "investigation" : "investigations"}`);
      router.refresh();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Unable to delete saved investigations.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink">
      <DashboardSidebar
        user={user}
        repositories={repositories}
        selectedRepository={selectedRepository}
        workspaces={workspaceLinks}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(data.workspace.id)}`}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onCloseMobile={() => setMobileOpen(false)}
        onSelectRepository={() => undefined}
        activeItem="settings"
        settingsActive
        settingsHref={settingsHref}
        workspaceName={data.workspace.slug}
        workspaceId={data.workspace.id}
        isDemoWorkspace={false}
        evolutionLayout
      />
      <div className={`settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 ${collapsed ? "lg:ml-16" : "lg:ml-[240px]"}`}>
        <DashboardHeader
          user={user}
          onOpenSearch={() => setShowSearch(true)}
          mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-settings-muted hover:bg-settings-prefix focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-settings-accent lg:hidden"><Menu aria-hidden="true" className="h-5 w-5" /></button>}
          workspaceName={data.workspace.slug}
          subBreadcrumb="Settings"
          pageTitle="AI & Data"
          compact
          compactSearch
          showAccountControls={false}
        />
        <SettingsContentLayout previewHref={settingsHref} active="ai-data" workspaceId={data.workspace.id}>
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6">
            <header className="flex flex-col gap-1 border-b border-settings-outline pb-4">
              <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">AI &amp; Data</h1>
              <p className="text-[15px] leading-[22px] text-settings-muted">AI Investigations availability, code-processing boundaries and data deletion for {data.workspace.name}.</p>
            </header>

            {!enabled ? <SettingsBanner>AI Investigations are turned off for this workspace. Saved reports stay readable; new investigations and follow-ups are paused.</SettingsBanner> : null}

            <section aria-labelledby="ai-access-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="ai-access-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">AI Investigations access</h2>
              {!canEdit ? <p className="rounded-md bg-settings-prefix px-3 py-2 text-[13px] leading-[18px] text-settings-muted">Only owners and admins can change these settings.</p> : null}
              <SettingsToggle label="Enable AI Investigations" description="Allows members to run evidence-backed investigations and follow-ups across repositories they can read on GitHub. Disabling pauses new investigations while keeping saved reports readable." checked={enabled} disabled={!canEdit || saving} onChange={(value) => void handleToggle(value)} />
            </section>

            <section aria-labelledby="code-access-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="code-access-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">Code access &amp; exclusions</h2>
              <SettingsDefinitionList>
                <SettingsDefinitionRow label="GitHub permissions">
                  <p className="text-settings-ink">Checked before each investigation run</p>
                  <p>RepoTapestry checks the signed-in member’s GitHub access before retrieving source for an investigation. Access checks may be cached for up to five minutes.</p>
                </SettingsDefinitionRow>
                <SettingsDefinitionRow label="Excluded repositories">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-settings-ink tabular-nums">
                      {data.excludedRepositories.totalCount === 0 ? "No repositories excluded" : <>
                        {data.excludedRepositories.totalCount} {data.excludedRepositories.totalCount === 1 ? "repository" : "repositories"} excluded
                        {data.excludedRepositories.visibleNames.length ? <> ({data.excludedRepositories.visibleNames.map((name) => <code key={name} className="font-rt-mono text-[12px] leading-4">{name}</code>).reduce((a, b) => <>{a}, {b}</>)})</> : null}
                        {data.excludedRepositories.hiddenCount > 0 ? <> · {data.excludedRepositories.hiddenCount} additional {data.excludedRepositories.hiddenCount === 1 ? "repository" : "repositories"} not shown because GitHub access could not be confirmed</> : null}
                      </>}
                    </p>
                    <a href={`/dashboard/repositories?workspace=${encodeURIComponent(data.workspace.id)}`} className="text-[12px] leading-4 font-medium text-settings-accent hover:underline">Manage in Repositories</a>
                  </div>
                  <p>Excluded repositories remain searchable in Code Search, but cannot be used as the scope for AI Investigations.</p>
                </SettingsDefinitionRow>
                <SettingsDefinitionRow label="File exclusions">
                  <p className="text-settings-ink">{data.indexingExclusions.skipBuiltIns ? "Built-in exclusions are enabled" : "Optional built-in exclusions are disabled"}</p>
                  <p>Secret-looking paths and text files over {indexedTextLimitLabel} are always excluded. {data.indexingExclusions.skipBuiltIns ? "Binary files, lockfiles, minified files and configured build or vendor paths are also excluded." : "Other built-in file exclusions are currently disabled."} {data.workspacePatternsConfigured ? "Workspace exclusion patterns are also enforced during retrieval." : "No workspace exclusion patterns are configured."}</p>
                  <a href={`/dashboard/settings/indexing?workspace=${encodeURIComponent(data.workspace.id)}`} className="inline-block pt-1 text-[12px] leading-4 font-medium text-settings-accent hover:underline">Indexing settings</a>
                </SettingsDefinitionRow>
              </SettingsDefinitionList>
            </section>

            <section aria-labelledby="data-processing-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="data-processing-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">How your data is processed</h2>
              <SettingsDefinitionList>
                <SettingsDefinitionRow label="Stored by RepoTapestry">
                  Repository indexes including indexed source file contents, dependency graphs, commit history metadata, saved investigation reports and commit-pinned evidence snippets.
                </SettingsDefinitionRow>
                <SettingsDefinitionRow label="Sent to model provider">
                  <p>Investigations send the question and retrieved source snippets, including file paths and pinned commit IDs. Evolution summaries may also send the commit message, changed file list and bounded diffs.</p>
                  <p className="pt-1">Retrieved source can still contain sensitive information. Workspace owners should consider that before connecting repositories.</p>
                </SettingsDefinitionRow>
                <SettingsDefinitionRow label="Model training">
                  <p className="text-settings-ink">{terms.statement}</p>
                  <p>{terms.detail}</p>
                  {data.provider.privacyTermsUrl ? <a href={data.provider.privacyTermsUrl} target="_blank" rel="noreferrer" className="inline-block pt-1 text-[12px] leading-4 font-medium text-settings-accent hover:underline">View subprocessors and privacy terms</a> : null}
                </SettingsDefinitionRow>
              </SettingsDefinitionList>
            </section>

            <section aria-labelledby="investigation-storage-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="investigation-storage-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">Investigation storage</h2>
              <SettingsDefinitionList>
                <SettingsDefinitionRow label="Retention">
                  <p className="text-settings-ink">Retained until deleted</p>
                  <p>Saved investigations and their cited evidence remain available until deleted by a workspace owner or when the workspace is deleted.</p>
                </SettingsDefinitionRow>
                <SettingsDefinitionRow label="Workspace scope">
                  Saved investigation records and evidence are stored within this workspace.
                </SettingsDefinitionRow>
              </SettingsDefinitionList>
            </section>

            <section aria-labelledby="danger-zone-heading" className="flex flex-col gap-2 pb-8">
              <h2 id="danger-zone-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink">Danger zone</h2>
              {!canDelete ? <p className="rounded-md bg-settings-prefix px-3 py-2 text-[13px] leading-[18px] text-settings-muted">Only workspace owners can delete saved investigations.</p> : null}
              <div className="flex flex-col gap-4 rounded-xl border border-settings-danger-border bg-settings-surface p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex max-w-[512px] flex-col gap-1">
                  <h3 className="text-[14px] leading-5 font-medium text-settings-ink">Delete all saved AI investigations</h3>
                  <p className="text-[13px] leading-[18px] text-settings-muted">{savedInvestigationDeleteCopy(savedCount, data.workspace.name)}</p>
                </div>
                <button ref={deleteTriggerRef} type="button" disabled={!canDelete || savedCount === 0} title={!canDelete ? "Only workspace owners can delete saved investigations" : savedCount === 0 ? "There are no saved investigations to delete" : undefined} onClick={() => { setDeleteText(""); setDeleteError(""); setDeleteOpen(true); }} className="settings-action shrink-0 rounded-md border border-settings-danger-outline bg-settings-surface px-2 py-1 text-[12px] leading-4 font-medium text-settings-danger-button hover:border-settings-danger-hover-outline hover:bg-settings-danger-hover disabled:cursor-not-allowed disabled:opacity-50">Delete all…</button>
              </div>
            </section>
          </div>
        </SettingsContentLayout>
      </div>

      <DashboardSearchDialog open={showSearch} onClose={() => setShowSearch(false)} onChoose={handleSearchChoose} repositoryResults={searchRepositories} settingsHref={settingsHref} />
      <SettingsActionModal open={deleteOpen} title="Delete All Saved Investigations" onClose={() => { if (!deleting) setDeleteOpen(false); }} footer={<>
        <button type="button" disabled={deleting} onClick={() => setDeleteOpen(false)} className="settings-action rounded-md border border-settings-outline bg-settings-surface px-4 py-1 text-[12px] leading-4 font-medium text-settings-ink">Cancel</button>
        <button type="button" disabled={deleting || deleteText !== data.workspace.slug || !canDelete} onClick={() => void handleDelete()} className="settings-action rounded-md border border-[#DC2626] bg-[#DC2626] px-4 py-1 text-[12px] leading-4 font-medium text-white hover:bg-[#B91C1C] disabled:cursor-not-allowed disabled:opacity-45">{deleting ? "Deleting…" : "Delete all"}</button>
      </>}>
        <p className="text-[13px] leading-[18px] text-settings-muted">{savedInvestigationDeleteCopy(savedCount, data.workspace.name)}</p>
        <SettingsConfirmByTyping id="confirm-workspace-slug" label={<>Type <code className="font-rt-mono text-[12px] leading-4">{data.workspace.slug}</code> to confirm.</>} expected={data.workspace.slug} value={deleteText} onChange={setDeleteText} />
        {deleteError ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{deleteError}</p> : null}
      </SettingsActionModal>
      <SettingsToast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
