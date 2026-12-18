"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  Menu,
  X,
} from "lucide-react";
import {
  DashboardHeader,
  DashboardSearchDialog,
  type DashboardSearchSelection,
  type DashboardUser,
} from "@/components/dashboard/dashboard-header";
import {
  DashboardSidebar,
  type DashboardWorkspaceLink,
} from "@/components/dashboard/dashboard-sidebar";
import type {
  SettingsGeneralData,
  SettingsLandingPage,
} from "@/lib/settings/general-fixture";
import { can } from "@/lib/settings/permissions";
import { useSettingsFormState } from "@/lib/settings/use-settings-form-state";
import { formatSettingsDate } from "@/lib/settings/format";
import { SettingsContentLayout } from "@/components/settings/settings-layout";

type EditableIdentity = {
  name: string;
  slug: string;
  description: string;
};

type SlugCheckState = "idle" | "checking" | "available" | "taken" | "invalid" | "error";

function errorMessage(payload: unknown, fallback: string): string {
  if (
    payload && typeof payload === "object" && "error" in payload &&
    payload.error && typeof payload.error === "object" &&
    "message" in payload.error && typeof payload.error.message === "string"
  ) return payload.error.message;
  return fallback;
}

function errorField(payload: unknown): keyof EditableIdentity | undefined {
  if (
    payload && typeof payload === "object" && "error" in payload &&
    payload.error && typeof payload.error === "object" &&
    "field" in payload.error &&
    (payload.error.field === "name" || payload.error.field === "slug" || payload.error.field === "description")
  ) return payload.error.field;
  return undefined;
}

const LANDING_PAGES: readonly {
  value: SettingsLandingPage;
  label: string;
}[] = [
  { value: "OVERVIEW", label: "Overview" },
  { value: "REPOSITORIES", label: "Repositories" },
  { value: "CODE_SEARCH", label: "Code Search" },
  { value: "ARCHITECTURE", label: "Architecture" },
  { value: "EVOLUTION", label: "Evolution" },
  { value: "INVESTIGATIONS", label: "AI investigations" },
];

function initialFor(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || "W";
}

function toIdentity(data: SettingsGeneralData): EditableIdentity {
  return {
    name: data.workspace.name,
    slug: data.workspace.slug,
    description: data.workspace.description,
  };
}

function areIdentitiesEqual(left: EditableIdentity, right: EditableIdentity): boolean {
  return left.name === right.name && left.slug === right.slug && left.description === right.description;
}

function FieldLabel({
  htmlFor,
  children,
}: {
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="text-[12px] leading-4 font-medium text-settings-ink"
    >
      {children}
    </label>
  );
}

function SectionHeading({
  id,
  title,
  description,
}: {
  id: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h2
        id={id}
        className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px] text-settings-ink"
      >
        {title}
      </h2>
      {description ? (
        <p className="text-[13px] leading-[18px] text-settings-muted">
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function SettingsGeneralPage({
  data,
  mode = "preview",
  previewHref = "/dashboard/settings/preview",
  viewer,
  workspaces: availableWorkspaces,
}: {
  data: SettingsGeneralData;
  mode?: "preview" | "live";
  previewHref?: string;
  viewer?: DashboardUser;
  workspaces?: DashboardWorkspaceLink[];
}) {
  const router = useRouter();
  const [currentData, setCurrentData] = useState(data);
  const {
    saved,
    draft,
    setSaved,
    setDraft,
    dirty,
  } = useSettingsFormState(() => toIdentity(data), areIdentitiesEqual);
  const [landingPage, setLandingPage] = useState(data.preferences.defaultLandingPage);
  const [repositoryId, setRepositoryId] = useState(
    data.preferences.defaultRepositoryId ?? "",
  );
  const [copyState, setCopyState] = useState(false);
  const [savePulse, setSavePulse] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(true);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const [slugCheck, setSlugCheck] = useState<SlugCheckState>("idle");
  const [formError, setFormError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof EditableIdentity, string>>>({});
  const [formStatus, setFormStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingPreference, setSavingPreference] = useState(false);
  const [slugConfirmOpen, setSlugConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sidebarRepositoryId, setSidebarRepositoryId] = useState(data.preferences.defaultRepositoryId ?? "");
  const deleteInputRef = useRef<HTMLInputElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const version = currentData.workspace.updatedAt;

  useEffect(() => {
    document.title = `${currentData.workspace.name} · General Settings | RepoTapestry`;
  }, [currentData.workspace.name]);

  const canEdit = can(currentData.workspace.role, "EDIT_SETTINGS");
  const canDelete = can(currentData.workspace.role, "DELETE_WORKSPACE");
  const slugFormatValid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draft.slug) && draft.slug.length >= 3 && draft.slug.length <= 40;
  const displayedSlugCheck: SlugCheckState = mode !== "live" || !canEdit || draft.slug === saved.slug
    ? "idle"
    : !slugFormatValid
      ? "invalid"
      : slugCheck;
  const sampleUser: DashboardUser = viewer ?? {
    name: currentData.workspace.owner.name,
    email: `${currentData.workspace.owner.handle}@example.com`,
  };
  const currentWorkspaceLinks: DashboardWorkspaceLink[] = [
    {
      id: currentData.workspace.id,
      name: currentData.workspace.name,
      slug: currentData.workspace.slug,
      role: currentData.workspace.role,
    },
  ];
  const workspaceLinks = availableWorkspaces
    ? availableWorkspaces.map((workspace) => workspace.id === currentData.workspace.id
      ? { ...workspace, name: currentData.workspace.name, slug: currentData.workspace.slug }
      : workspace)
    : currentWorkspaceLinks;
  const repositories = currentData.repositories.map((repository) => ({
    id: repository.id,
    fullName: repository.fullName,
  }));
  const selectedRepository = repositories.find((item) => item.id === repositoryId) ?? null;
  const selectedSidebarRepository = repositories.find((item) => item.id === sidebarRepositoryId) ?? selectedRepository;

  function updateDraft(field: keyof EditableIdentity, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError("");
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(currentData.workspace.id);
      setCopyState(true);
      window.setTimeout(() => setCopyState(false), 1500);
    } catch {
      setCopyState(false);
    }
  }

  async function saveIdentity() {
    if (!dirty || !canEdit || saving) return;
    setSaving(true);
    setFormError("");
    setFieldErrors({});
    setFormStatus("Saving changes…");
    try {
      if (mode === "preview") {
        setSaved(draft);
        setFormStatus("All changes saved in this preview.");
      } else {
        const changedFields = {
          ...(draft.name !== saved.name ? { name: draft.name } : {}),
          ...(draft.slug !== saved.slug ? { slug: draft.slug } : {}),
          ...(draft.description !== saved.description ? { description: draft.description } : {}),
        };
        const response = await fetch(`/api/workspaces/${encodeURIComponent(currentData.workspace.id)}/settings/general`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...changedFields, version }),
        });
        const payload: unknown = await response.json();
        if (!response.ok) {
          const field = errorField(payload);
          if (field) setFieldErrors({ [field]: errorMessage(payload, "This value is invalid.") });
          throw new Error(errorMessage(payload, "Unable to save workspace settings."));
        }
        const settings = (payload as { settings: SettingsGeneralData }).settings;
        setCurrentData(settings);
        const nextIdentity = toIdentity(settings);
        setDraft(nextIdentity);
        setSaved(nextIdentity);
        setFormStatus("All changes saved.");
        router.refresh();
      }
      setSavePulse(true);
      window.setTimeout(() => setSavePulse(false), 1500);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Unable to save workspace settings.");
      setFormStatus("Couldn't save. Try again.");
    } finally {
      setSaving(false);
      setSlugConfirmOpen(false);
    }
  }

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || !canEdit) return;
    if (draft.slug !== saved.slug && mode === "live") {
      setSlugConfirmOpen(true);
      return;
    }
    void saveIdentity();
  }

  function handleCancel() {
    setDraft(saved);
    setFormError("");
    setFieldErrors({});
    setFormStatus("");
  }

  async function savePreference(field: "defaultLandingPage" | "defaultRepositoryId", value: SettingsLandingPage | string) {
    if (!canEdit) return;
    const previousLandingPage = landingPage;
    const previousRepositoryId = repositoryId;
    if (field === "defaultLandingPage") setLandingPage(value as SettingsLandingPage);
    else setRepositoryId(value);
    if (mode === "preview") {
      setFormStatus("Preference saved in this preview.");
      window.setTimeout(() => setFormStatus(""), 1500);
      return;
    }
    setSavingPreference(true);
    setFormError("");
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(currentData.workspace.id)}/settings/preferences`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value, version }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to save workspace preference."));
      const settings = (payload as { settings: SettingsGeneralData }).settings;
      setCurrentData(settings);
      setLandingPage(settings.preferences.defaultLandingPage);
      setRepositoryId(settings.preferences.defaultRepositoryId ?? "");
      setFormStatus("Preference saved.");
      window.setTimeout(() => setFormStatus(""), 1500);
      router.refresh();
    } catch (error) {
      setLandingPage(previousLandingPage);
      setRepositoryId(previousRepositoryId);
      setFormError(error instanceof Error ? error.message : "Unable to save workspace preference.");
    } finally {
      setSavingPreference(false);
    }
  }

  async function handleDeleteWorkspace() {
    if (!canDelete || deleteText !== currentData.workspace.name || mode !== "live" || deleting) return;
    setDeleting(true);
    setFormError("");
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(currentData.workspace.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: currentData.workspace.name }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to delete workspace."));
      try {
        window.localStorage.removeItem(`repotapestry:recent-searches:${currentData.workspace.id}`);
      } catch {
        // Local storage may be unavailable; the server remains the source of truth.
      }
      const nextWorkspace = workspaceLinks.find((workspace) => workspace.id !== currentData.workspace.id);
      if (nextWorkspace) router.push(`/dashboard?workspace=${encodeURIComponent(nextWorkspace.id)}`);
      else router.push("/workspaces");
      router.refresh();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Unable to delete workspace.");
      setDeleting(false);
    }
  }

  useEffect(() => {
    if (mode !== "live" || !canEdit || draft.slug === saved.slug || !slugFormatValid) return;
    const controller = new AbortController();
    const checkingTimeout = window.setTimeout(() => setSlugCheck("checking"), 0);
    const timeout = window.setTimeout(() => {
      void fetch(`/api/workspaces/${encodeURIComponent(currentData.workspace.id)}/slug-available?slug=${encodeURIComponent(draft.slug)}`, {
        signal: controller.signal,
        cache: "no-store",
      })
        .then(async (response) => {
          if (!response.ok) throw new Error("Could not check slug availability.");
          return (await response.json()) as { available?: boolean };
        })
        .then((result) => setSlugCheck(result.available ? "available" : "taken"))
        .catch((error: unknown) => {
          if (!(error instanceof DOMException && error.name === "AbortError")) setSlugCheck("error");
        });
    }, 350);
    return () => {
      window.clearTimeout(checkingTimeout);
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [canEdit, currentData.workspace.id, draft.slug, mode, saved.slug, slugFormatValid]);

  useEffect(() => {
    if (!dirty) return;
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    function confirmInternalNavigation(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank") return;
      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.href === window.location.href) return;
      if (!window.confirm("You have unsaved workspace changes. Leave this page and discard them?")) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    document.addEventListener("click", confirmInternalNavigation, true);
    return () => document.removeEventListener("click", confirmInternalNavigation, true);
  }, [dirty]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!dirty || !canEdit) return;
        if (draft.slug !== saved.slug && mode === "live") setSlugConfirmOpen(true);
        else void saveIdentity();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  useEffect(() => {
    if (deleteOpen) deleteInputRef.current?.focus();
  }, [deleteOpen]);

  const mobileMenuButton = (
    <button
      type="button"
      aria-label="Open navigation"
      onClick={() => setMobileOpen(true)}
      className="settings-action inline-flex h-8 w-8 items-center justify-center rounded-xl border border-settings-outline bg-settings-surface text-settings-muted lg:hidden"
    >
      <Menu aria-hidden="true" className="h-4 w-4" />
    </button>
  );

  function handleSearchChoose(selection: DashboardSearchSelection) {
    if (selection.repositoryId) setSidebarRepositoryId(selection.repositoryId);
  }

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink">
      <DashboardSidebar
        user={sampleUser}
        repositories={repositories}
        selectedRepository={selectedSidebarRepository}
        workspaces={workspaceLinks}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(currentData.workspace.id)}`}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onCloseMobile={() => setMobileOpen(false)}
        onSelectRepository={(repository) => setSidebarRepositoryId(repository.id)}
        activeItem="settings"
        settingsActive
        settingsHref={previewHref}
        workspaceName={currentData.workspace.slug}
        workspaceId={currentData.workspace.id}
        isDemoWorkspace={false}
        evolutionLayout
      />

      <div
        className={`settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 ${collapsed ? "lg:ml-16" : "lg:ml-[240px]"}`}
      >
        <DashboardHeader
          user={sampleUser}
          onOpenSearch={() => setShowSearch(true)}
          mobileMenuButton={mobileMenuButton}
          workspaceName={currentData.workspace.slug}
          subBreadcrumb="Settings"
          pageTitle="General"
          compact
          compactSearch
          showAccountControls={false}
        />

        <SettingsContentLayout previewHref={previewHref} workspaceId={currentData.workspace.id}>
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-8">
              <header className="flex flex-col gap-1 border-b border-settings-outline pb-4">
                <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">
                  General
                </h1>
                <p className="text-[15px] leading-[22px] text-settings-muted">
                  Manage your workspace identity and basic configuration.
                </p>
              </header>

              <section
                aria-labelledby="workspace-identity-title"
                className="flex flex-col gap-4 border-b border-settings-outline pb-6"
              >
                <SectionHeading
                  id="workspace-identity-title"
                  title="Workspace identity"
                  description="How your organization appears across repositories, investigations, and member invites."
                />
                {!canEdit ? (
                  <p className="rounded-md bg-settings-prefix px-3 py-2 text-[13px] leading-[18px] text-settings-muted">
                    Only owners and admins can change these settings.
                  </p>
                ) : null}
                <form className="flex flex-col gap-4" onSubmit={handleSave}>
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-settings-outline bg-settings-surface p-4">
                    <div className="flex min-w-0 items-center gap-4">
                      {currentData.workspace.iconUrl ? (
                        // The image URL comes from the trusted settings API in the real route.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={currentData.workspace.iconUrl}
                          alt=""
                          className="h-11 w-11 shrink-0 rounded-xl object-cover"
                        />
                      ) : (
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-settings-avatar-ink font-headline text-[20px] leading-7 font-semibold text-settings-avatar-text">
                          {initialFor(draft.name)}
                        </span>
                      )}
                      <span className="min-w-0">
                        <span className="block text-[14px] leading-5 font-medium text-settings-ink">
                          Workspace icon
                        </span>
                        <span className="mt-1 block text-[13px] leading-[18px] text-settings-muted">
                          PNG or SVG, recommended 256×256px.
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled
                      title="Icon upload is not available yet"
                      className="settings-action shrink-0 rounded-md border border-settings-outline bg-settings-surface px-2 py-1 text-[12px] leading-4 font-medium text-settings-muted opacity-50"
                    >
                      Edit icon
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
                      <input
                        id="workspace-name"
                        name="name"
                        value={draft.name}
                        disabled={!canEdit}
                        onChange={(event) => updateDraft("name", event.target.value)}
                        className="settings-field min-h-10 rounded-md border border-settings-outline bg-settings-surface px-2 text-[15px] leading-[22px] text-settings-ink disabled:cursor-not-allowed disabled:text-settings-muted"
                        maxLength={60}
                        required
                        aria-invalid={Boolean(fieldErrors.name)}
                        aria-describedby={fieldErrors.name ? "workspace-name-error" : undefined}
                      />
                      {fieldErrors.name ? <p id="workspace-name-error" role="alert" className="text-[13px] leading-[18px] text-settings-danger">{fieldErrors.name}</p> : null}
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="workspace-slug">Workspace slug</FieldLabel>
                      <div className="flex min-h-10 overflow-hidden rounded-md border border-settings-outline bg-settings-surface focus-within:border-settings-accent-hover focus-within:shadow-[0_0_0_1px_var(--color-settings-accent-hover)]">
                        <span className="flex shrink-0 items-center border-r border-settings-outline bg-settings-prefix px-2 font-rt-mono text-[12px] leading-4 font-medium text-settings-muted">
                          repotapestry.dev/
                        </span>
                        <input
                          id="workspace-slug"
                          name="slug"
                          value={draft.slug}
                          disabled={!canEdit}
                          onChange={(event) =>
                            updateDraft(
                              "slug",
                              event.target.value
                                .toLowerCase()
                                .replace(/[^a-z0-9-]/g, "")
                                .replace(/-{2,}/g, "-")
                                .replace(/^-+|-+$/g, ""),
                            )
                          }
                          className="settings-field min-w-0 flex-1 border-0 bg-transparent px-2 font-rt-mono text-[12px] leading-[18px] text-settings-ink outline-none disabled:cursor-not-allowed disabled:text-settings-muted"
                          maxLength={40}
                          required
                          aria-invalid={Boolean(fieldErrors.slug) || displayedSlugCheck === "taken" || displayedSlugCheck === "invalid"}
                          aria-describedby={`workspace-slug-help${fieldErrors.slug ? " workspace-slug-error" : ""}`}
                        />
                      </div>
                      <p id="workspace-slug-help" aria-live="polite" className="min-h-[18px] text-[13px] leading-[18px] text-settings-muted">
                        {displayedSlugCheck === "checking" ? "Checking slug availability…" : null}
                        {displayedSlugCheck === "available" ? "Slug is available. This is a unique display identifier; routes use an internal workspace ID." : null}
                        {displayedSlugCheck === "taken" ? <span className="text-settings-danger">That slug is already in use.</span> : null}
                        {displayedSlugCheck === "invalid" ? <span className="text-settings-danger">Use 3–40 lowercase letters, numbers, and single hyphens.</span> : null}
                        {displayedSlugCheck === "error" ? "Availability could not be checked. Save will validate it." : null}
                        {displayedSlugCheck === "idle" ? "Workspace routes use an internal ID; this slug is a unique display identifier." : null}
                      </p>
                      {fieldErrors.slug ? <p id="workspace-slug-error" role="alert" className="text-[13px] leading-[18px] text-settings-danger">{fieldErrors.slug}</p> : null}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <FieldLabel htmlFor="workspace-description">Description</FieldLabel>
                    <textarea
                      id="workspace-description"
                      name="description"
                      rows={2}
                      value={draft.description}
                      disabled={!canEdit}
                      onChange={(event) => updateDraft("description", event.target.value)}
                      className="settings-field resize-none rounded-md border border-settings-outline bg-settings-surface px-2 py-2 text-[15px] leading-[22px] text-settings-ink disabled:cursor-not-allowed disabled:text-settings-muted"
                      maxLength={280}
                      aria-invalid={Boolean(fieldErrors.description)}
                      aria-describedby={fieldErrors.description ? "workspace-description-error" : undefined}
                    />
                    {fieldErrors.description ? <p id="workspace-description-error" role="alert" className="text-[13px] leading-[18px] text-settings-danger">{fieldErrors.description}</p> : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p aria-live="polite" className="text-[13px] leading-[18px] text-settings-muted">
                      {formError ? "Couldn't save. Try again." : dirty ? "Unsaved changes" : savePulse ? "✓ All changes saved" : formStatus || "All changes saved"}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!dirty || !canEdit || saving}
                        onClick={handleCancel}
                        className="settings-action rounded-md border border-settings-outline bg-settings-surface px-2 py-1 text-[12px] leading-4 font-medium text-settings-muted disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={!dirty || !canEdit || saving || (mode === "live" && (displayedSlugCheck === "taken" || displayedSlugCheck === "invalid" || displayedSlugCheck === "checking"))}
                        className="settings-action rounded-md bg-settings-accent px-4 py-1 text-[12px] leading-4 font-medium text-white hover:bg-settings-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {saving ? <><LoaderCircle aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 animate-spin" />Saving…</> : "Save changes"}
                      </button>
                    </div>
                  </div>
                  {formError ? <p role="alert" className="text-[13px] leading-[18px] text-settings-danger">{formError}</p> : null}
                </form>
              </section>

              <section
                aria-labelledby="workspace-preferences-title"
                className="flex flex-col gap-4 border-b border-settings-outline pb-6"
              >
                <SectionHeading
                  id="workspace-preferences-title"
                  title="Workspace preferences"
                  description="Default entry points for members opening this workspace."
                />
                <div className="overflow-hidden rounded-xl border border-settings-outline bg-settings-surface">
                  <div className="flex flex-col gap-3 border-b border-settings-outline p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-col gap-1">
                      <label htmlFor="default-landing" className="text-[14px] leading-5 font-medium text-settings-ink">
                        Default landing page
                      </label>
                      <p className="text-[13px] leading-[18px] text-settings-muted">
                        Destination opened after signing in to {currentData.workspace.name}.
                      </p>
                    </div>
                    <div className="relative w-full sm:w-[208px]">
                      <select
                        id="default-landing"
                        value={landingPage}
                        onChange={(event) => void savePreference("defaultLandingPage", event.target.value as SettingsLandingPage)}
                        disabled={!canEdit || savingPreference}
                        className="settings-select min-h-[34px] w-full appearance-none rounded-md border border-settings-outline bg-settings-surface px-2 pr-8 text-[13px] leading-[18px] text-settings-ink"
                      >
                        {LANDING_PAGES.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-settings-muted" />
                    </div>
                  </div>
                  <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-col gap-1">
                      <label htmlFor="default-repository" className="text-[14px] leading-5 font-medium text-settings-ink">
                        Default repository
                      </label>
                      <p className="text-[13px] leading-[18px] text-settings-muted">
                        Members without access see their first permitted repository.
                      </p>
                    </div>
                    <div className="relative w-full sm:w-[208px]">
                      <select
                        id="default-repository"
                        value={repositoryId}
                        onChange={(event) => void savePreference("defaultRepositoryId", event.target.value)}
                        disabled={!canEdit || savingPreference}
                        className="settings-select min-h-[34px] w-full appearance-none rounded-md border border-settings-outline bg-settings-surface px-2 pr-8 font-rt-mono text-[12px] leading-4 font-medium text-settings-ink"
                      >
                        <option value="">First permitted repository</option>
                        {currentData.repositories.map((repository) => (
                          <option key={repository.id} value={repository.id}>{repository.fullName}</option>
                        ))}
                      </select>
                      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-settings-muted" />
                    </div>
                  </div>
                  {savingPreference ? <p role="status" className="px-4 pb-3 text-[12px] text-settings-muted">Saving preference…</p> : null}
                  {formError ? <p role="alert" className="px-4 pb-3 text-[13px] leading-[18px] text-settings-danger">{formError}</p> : null}
                  {formStatus && !dirty ? <p role="status" className="px-4 pb-3 text-[12px] text-settings-muted">{formStatus}</p> : null}
                </div>
              </section>

              <section
                aria-labelledby="workspace-information-title"
                className="flex flex-col gap-4 border-b border-settings-outline pb-6"
              >
                <SectionHeading id="workspace-information-title" title="Workspace information" />
                <dl className="overflow-hidden rounded-xl border border-settings-outline bg-settings-surface">
                  <div className="flex items-center justify-between gap-4 border-b border-settings-outline px-4 py-2">
                    <dt className="text-[13px] leading-[18px] text-settings-muted">Created</dt>
                    <dd suppressHydrationWarning className="tabular-nums text-[13px] leading-[18px] text-settings-ink">{formatSettingsDate(currentData.workspace.createdAt)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-b border-settings-outline px-4 py-2">
                    <dt className="text-[13px] leading-[18px] text-settings-muted">Owner</dt>
                    <dd className="text-[13px] leading-[18px] text-settings-ink">{currentData.workspace.owner.name} <code className="font-rt-mono text-[12px] leading-4 text-settings-muted">@{currentData.workspace.owner.handle}</code></dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 px-4 py-2">
                    <dt className="text-[13px] leading-[18px] text-settings-muted">Workspace ID</dt>
                    <dd className="flex items-center gap-2 text-[13px] leading-[18px] text-settings-ink">
                      <code className="font-rt-mono text-[12px] leading-4">{currentData.workspace.id}</code>
                      <button
                        type="button"
                        onClick={() => void handleCopy()}
                        className="settings-action inline-flex items-center gap-1 rounded-md border border-settings-outline bg-settings-surface px-2 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-prefix"
                      >
                        {copyState ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}
                        <span aria-live="polite">{copyState ? "Copied" : "Copy"}</span>
                      </button>
                    </dd>
                  </div>
                </dl>
              </section>

              <section aria-labelledby="danger-zone-title" className="flex flex-col gap-2 pb-8">
                <SectionHeading id="danger-zone-title" title="Danger zone" />
                <div className="flex flex-col gap-4 rounded-xl border border-settings-danger-border bg-settings-surface p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-[14px] leading-5 font-medium text-settings-ink">Delete workspace</h3>
                    <p className="max-w-[470px] text-[13px] leading-[18px] text-settings-muted">
                      Only owners can do this. You&apos;ll be asked to type the workspace name. Deletes all indexes, graphs and saved investigations.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!canDelete}
                    title={!canDelete ? "Only workspace owners can delete this workspace" : undefined}
                    onClick={() => { deleteTriggerRef.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null; setDeleteOpen(true); }}
                    ref={deleteTriggerRef}
                    className="settings-action shrink-0 rounded-md border border-settings-danger-outline bg-settings-surface px-2.5 py-1.5 text-[14px] leading-5 font-medium text-settings-danger-button hover:border-settings-danger-hover-outline hover:bg-settings-danger-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Delete workspace
                  </button>
                </div>
              </section>
          </div>
        </SettingsContentLayout>
      </div>

      <DashboardSearchDialog
        open={showSearch}
        onClose={() => setShowSearch(false)}
        onChoose={handleSearchChoose}
        repositoryResults={currentData.repositories.map((repository) => ({
          id: repository.id,
          owner: repository.fullName.split("/")[0] ?? "",
          name: repository.fullName.split("/")[1] ?? repository.fullName,
          fullName: repository.fullName,
          branch: "main",
          commit: null,
          files: null,
        }))}
        settingsHref={`/dashboard/settings?workspace=${encodeURIComponent(currentData.workspace.id)}`}
      />

      {deleteOpen ? (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-settings-overlay p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleting) { setDeleteOpen(false); setDeleteText(""); deleteTriggerRef.current?.focus(); }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-workspace-title"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !deleting) { setDeleteOpen(false); setDeleteText(""); deleteTriggerRef.current?.focus(); }
              if (event.key === "Tab") {
                const focusable = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)');
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
              }
            }}
            className="w-full max-w-[480px] rounded-2xl border border-settings-outline bg-settings-surface p-6 shadow-[0_24px_64px_-16px_rgba(18,19,27,0.22)]"
          >
            <div className="flex items-start justify-between gap-4">
              <h2 id="delete-workspace-title" className="font-headline text-[20px] leading-7 font-semibold text-settings-ink">Delete workspace</h2>
              <button type="button" aria-label="Close dialog" disabled={deleting} onClick={() => { setDeleteOpen(false); setDeleteText(""); deleteTriggerRef.current?.focus(); }} className="settings-action rounded-md p-1 text-settings-muted hover:bg-settings-prefix disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /></button>
            </div>
            <p className="mt-3 text-[13px] leading-[18px] text-settings-muted">
              This will delete the workspace and its repositories, indexes, architecture graphs, saved investigations, and evolution history. GitHub accounts connected to your personal account are not affected.
            </p>
            <p className="mt-2 text-[13px] leading-[18px] font-medium text-settings-danger">This can&apos;t be undone.</p>
            <label htmlFor="delete-workspace-confirm" className="mt-5 block text-[12px] leading-4 font-medium text-settings-ink">Type {currentData.workspace.name} to confirm</label>
            <input
              ref={deleteInputRef}
              id="delete-workspace-confirm"
              value={deleteText}
              onChange={(event) => setDeleteText(event.target.value)}
              autoComplete="off"
              disabled={deleting}
              className="settings-field mt-1 min-h-10 w-full rounded-md border border-settings-outline bg-settings-surface px-2 text-[15px] leading-[22px] text-settings-ink"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={deleting} onClick={() => { setDeleteOpen(false); setDeleteText(""); deleteTriggerRef.current?.focus(); }} className="settings-action rounded-md border border-settings-outline bg-settings-surface px-3 py-2 text-[13px] font-medium text-settings-muted disabled:opacity-50">Cancel</button>
              <button type="button" onClick={() => void handleDeleteWorkspace()} disabled={deleteText !== currentData.workspace.name || deleting || mode !== "live"} className="settings-action rounded-md border border-settings-danger-outline bg-settings-surface px-3 py-2 text-[13px] font-medium text-settings-danger-button disabled:cursor-not-allowed disabled:opacity-50">{deleting ? "Deleting…" : "Delete workspace"}</button>
            </div>
            {formError ? <p role="alert" className="mt-3 text-[13px] leading-[18px] text-settings-danger">{formError}</p> : null}
          </section>
        </div>
      ) : null}

      {slugConfirmOpen ? (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-settings-overlay p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setSlugConfirmOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="slug-confirm-title" className="w-full max-w-[440px] rounded-2xl border border-settings-outline bg-settings-surface p-6 shadow-[0_24px_64px_-16px_rgba(18,19,27,0.22)]">
            <h2 id="slug-confirm-title" className="font-headline text-[20px] leading-7 font-semibold text-settings-ink">Change workspace slug?</h2>
            <p className="mt-3 text-[13px] leading-[18px] text-settings-muted">The slug is a unique display identifier. Workspace links continue to use the internal ID.</p>
            <p className="mt-2 font-rt-mono text-[13px] text-settings-ink">{saved.slug} <span className="text-settings-muted">→</span> {draft.slug}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={saving} onClick={() => setSlugConfirmOpen(false)} className="settings-action rounded-md border border-settings-outline bg-settings-surface px-3 py-2 text-[13px] font-medium text-settings-muted disabled:opacity-50">Cancel</button>
              <button type="button" disabled={saving || displayedSlugCheck === "checking" || displayedSlugCheck === "taken" || displayedSlugCheck === "invalid"} onClick={() => void saveIdentity()} className="settings-action rounded-md bg-settings-accent px-3 py-2 text-[13px] font-medium text-white hover:bg-settings-accent-hover disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Saving…" : "Confirm slug change"}</button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
