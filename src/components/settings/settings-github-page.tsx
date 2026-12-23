"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, CheckCircle2, CircleAlert, ExternalLink, Menu, Search } from "lucide-react";
import { DashboardHeader, DashboardSearchDialog, type DashboardSearchSelection, type DashboardUser } from "@/components/dashboard/dashboard-header";
import { DashboardSidebar, type DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";
import { SettingsActionModal, SettingsBanner, SettingsConfirmByTyping, SettingsStatusBadge, SettingsToast } from "@/components/settings/settings-primitives";
import { SettingsContentLayout } from "@/components/settings/settings-layout";
import { authClient } from "@/lib/auth-client";
import { mapGitHubOAuthError } from "@/lib/integrations/github-errors";
import { formatSettingsDate, formatSettingsRelativeTime } from "@/lib/settings/format";
import { describeGitHubScope } from "@/lib/settings/github-scopes";
import { reportedIndexingPercent } from "@/lib/settings/github-view-model";
import { can } from "@/lib/settings/permissions";
import type { GitHubSettingsData, GitHubSettingsRepository } from "@/lib/settings/github-fixture";

function apiError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload && payload.error && typeof payload.error === "object" && "message" in payload.error && typeof payload.error.message === "string") return payload.error.message;
  return fallback;
}

function statusBadge(repository: GitHubSettingsRepository) {
  if (repository.indexingStatus === "INDEXING") {
    const progress = reportedIndexingPercent(repository.indexingProgressPercent);
    return <span className="inline-flex flex-col items-end gap-1.5"><SettingsStatusBadge status="indexing">{progress === null ? "Indexing" : `Indexing ${progress}%`}</SettingsStatusBadge><span aria-hidden="true" className="relative h-1 w-12 overflow-hidden rounded-full bg-settings-indexing-track">{progress === null ? <span className="absolute inset-y-0 left-0 w-2/5 animate-pulse rounded-full bg-settings-accent" /> : <span className="absolute inset-y-0 left-0 rounded-full bg-settings-accent" style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />}</span>{progress !== null ? <span className="sr-only">Indexing progress: {progress}%</span> : null}</span>;
  }
  if (repository.indexingStatus === "READY" && repository.isOutOfDate) return <SettingsStatusBadge status="amber">Out of date</SettingsStatusBadge>;
  if (repository.indexingStatus === "READY") return <SettingsStatusBadge status="ready"><CheckCircle2 aria-hidden="true" className="mr-1 h-3 w-3" />Ready</SettingsStatusBadge>;
  if (repository.indexingStatus === "PENDING") return <SettingsStatusBadge status="pending">Queued</SettingsStatusBadge>;
  return <SettingsStatusBadge status="amber"><CircleAlert aria-hidden="true" className="mr-1 h-3 w-3" />Index failed</SettingsStatusBadge>;
}

function accountInitial(login: string | null): string {
  return (login?.trim().slice(0, 2) || "GH").toUpperCase();
}

export function SettingsGitHubPage({
  data: initialData,
  mode = "preview",
  viewer,
  workspaces = [],
}: {
  data: GitHubSettingsData;
  mode?: "preview" | "live";
  viewer?: DashboardUser;
  workspaces?: readonly DashboardWorkspaceLink[];
}) {
  const router = useRouter();
  const [data, setData] = useState(initialData);
  const [collapsed, setCollapsed] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnectText, setDisconnectText] = useState("");
  const [disconnecting, setDisconnecting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [serverRows, setServerRows] = useState<readonly GitHubSettingsRepository[] | null>(null);
  const [nextCursor, setNextCursor] = useState(data.repositories.nextCursor);
  const [showAll, setShowAll] = useState(false);
  const [resultCount, setResultCount] = useState(data.repositories.totalCount);
  const [repoAccessMessage, setRepoAccessMessage] = useState(data.connection.repositoryAccessMessage);
  const canDisconnect = can(data.workspace.role, "DISCONNECT_WORKSPACE_GITHUB");
  const user = viewer ?? { name: "Maya Lin", email: "maya@acme.dev" };
  const workspaceLinks = workspaces.length ? workspaces : [{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role: data.workspace.role }];
  const workspaceQuery = `?workspace=${encodeURIComponent(data.workspace.id)}`;
  const settingsHref = mode === "preview" ? "/dashboard/settings/preview/github" : `/dashboard/settings/github${workspaceQuery}`;
  const apiBase = `/api/workspaces/${encodeURIComponent(data.workspace.id)}/settings/github`;
  const sidebarRepositories = (data.repositories.allItems ?? data.repositories.items).map((repository) => ({ id: repository.id, fullName: repository.fullName }));
  const selectedRepository = sidebarRepositories[0] ?? null;
  const searchRepositories = (data.repositories.allItems ?? data.repositories.items).map((repository) => ({
    id: repository.id,
    owner: repository.fullName.split("/")[0] ?? "",
    name: repository.fullName.split("/")[1] ?? repository.fullName,
    fullName: repository.fullName,
    branch: repository.defaultBranch,
    commit: null,
    files: null,
  }));
  const visibleRows = useMemo(() => {
    const rows = serverRows ?? data.repositories.allItems ?? data.repositories.items;
    const normalized = filter.trim().toLocaleLowerCase();
    if (!normalized || serverRows) return rows;
    return rows.filter((repository) => repository.fullName.toLocaleLowerCase().includes(normalized));
  }, [data.repositories.allItems, data.repositories.items, filter, serverRows]);
  const localRows = data.repositories.allItems;
  const isLocalFiltering = localRows !== null && serverRows === null;
  const shownCount = filter.trim() && isLocalFiltering ? visibleRows.length : resultCount;

  useEffect(() => {
    document.title = `${data.workspace.name} · GitHub Settings | RepoTapestry`;
  }, [data.workspace.name]);

  const refreshData = useCallback(async () => {
    if (mode !== "live") return;
    const response = await fetch(apiBase, { cache: "no-store" });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(apiError(payload, "Unable to refresh GitHub settings."));
    const settings = (payload as { settings: GitHubSettingsData }).settings;
    setData(settings);
    setServerRows(null);
    setNextCursor(settings.repositories.nextCursor);
    setResultCount(settings.repositories.totalCount);
    setRepoAccessMessage(settings.connection.repositoryAccessMessage);
  }, [apiBase, mode]);

  useEffect(() => {
    if (mode !== "live") return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshData().catch((error: unknown) => {
        setRepoAccessMessage(error instanceof Error ? error.message : "Unable to refresh GitHub repository access.");
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [mode, refreshData]);

  useEffect(() => {
    if (mode !== "live") return;
    const params = new URLSearchParams(window.location.search);
    const githubResult = params.get("github");
    if (!githubResult) return;
    if (githubResult === "connected") {
      void (async () => {
        try {
          const response = await fetch(`${apiBase}/reconnect`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phase: "complete" }),
          });
          const payload: unknown = await response.json().catch(() => null);
          if (!response.ok) throw new Error(apiError(payload, "GitHub connected, but the workspace refresh did not finish."));
          await refreshData();
          setToast("Your GitHub account is connected.");
        } catch (error) {
          setToast(error instanceof Error ? error.message : "Unable to refresh GitHub settings.");
        } finally {
          router.replace(settingsHref, { scroll: false });
        }
      })();
    } else {
      const message = mapGitHubOAuthError(params.get("error"));
      const timeout = window.setTimeout(() => setToast(message), 0);
      router.replace(settingsHref, { scroll: false });
      return () => window.clearTimeout(timeout);
    }
  }, [apiBase, mode, refreshData, router, settingsHref]);

  useEffect(() => {
    if (mode !== "live" || !filter.trim() || localRows !== null) return;
    const timer = window.setTimeout(() => {
      setLoadingRepos(true);
      const params = new URLSearchParams({ q: filter.trim(), limit: "100" });
      void fetch(`${apiBase}?${params.toString()}`, { cache: "no-store" })
        .then(async (response) => {
          const payload: unknown = await response.json().catch(() => null);
          if (!response.ok) throw new Error(apiError(payload, "Unable to filter repositories."));
          const settings = (payload as { settings: GitHubSettingsData }).settings;
          setServerRows(settings.repositories.items);
          setNextCursor(settings.repositories.nextCursor);
          setResultCount(settings.repositories.totalCount);
        })
        .catch((error: unknown) => setToast(error instanceof Error ? error.message : "Unable to filter repositories."))
        .finally(() => setLoadingRepos(false));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [apiBase, filter, localRows, mode]);

  function handleSearchChoose(selection: DashboardSearchSelection) {
    if (selection.question && selection.repositoryId) {
      router.push(`/dashboard/investigations?workspace=${encodeURIComponent(data.workspace.id)}&repo=${encodeURIComponent(selection.repositoryId)}&q=${encodeURIComponent(selection.question)}`);
    }
  }

  async function startReconnect() {
    if (!data.connection.configured || connecting) return;
    if (mode === "preview") {
      setToast("GitHub account linking is available on the authenticated page.");
      return;
    }
    setConnecting(true);
    setToast(null);
    try {
      const preflight = await fetch(`${apiBase}/reconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phase: "start" }),
      });
      const preflightPayload: unknown = await preflight.json().catch(() => null);
      if (!preflight.ok) throw new Error(apiError(preflightPayload, "Unable to start GitHub connection."));
      const callback = preflightPayload as { callbackURL: string; errorCallbackURL: string };
      const result = await authClient.linkSocial({ provider: "github", callbackURL: callback.callbackURL, errorCallbackURL: callback.errorCallbackURL });
      if (result.error) throw new Error(result.error.message || "Unable to start GitHub connection.");
      if (result.data?.url && result.data.redirect === false) window.location.assign(result.data.url);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to start GitHub connection.");
      setConnecting(false);
    }
  }

  async function scheduleDisconnect() {
    if (!canDisconnect || disconnecting || disconnectText !== data.workspace.slug) return;
    if (mode === "preview") {
      const deleteAfter = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      setData((current) => ({ ...current, connection: { ...current.connection, pendingDisconnect: { deleteAfter } } }));
      setDisconnectOpen(false);
      setDisconnectText("");
      setToast("GitHub data removal is scheduled for 7 days from now.");
      return;
    }
    setDisconnecting(true);
    try {
      const response = await fetch(`${apiBase}/disconnect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: disconnectText }) });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiError(payload, "Unable to schedule GitHub disconnect."));
      const result = payload as { deleteAfter: string };
      setData((current) => ({ ...current, connection: { ...current.connection, pendingDisconnect: { deleteAfter: result.deleteAfter } } }));
      setDisconnectOpen(false);
      setDisconnectText("");
      setToast("GitHub data removal is scheduled for 7 days from now.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to schedule GitHub disconnect.");
    } finally {
      setDisconnecting(false);
    }
  }

  async function loadAllRepositories() {
    if (data.repositories.allItems) {
      setShowAll(true);
      setResultCount(data.repositories.totalCount);
      return;
    }
    if (mode === "preview") {
      setShowAll(true);
      return;
    }
    setLoadingRepos(true);
    try {
      const params = new URLSearchParams({ limit: "100", ...(filter.trim() ? { q: filter.trim() } : {}) });
      const response = await fetch(`${apiBase}?${params.toString()}`, { cache: "no-store" });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiError(payload, "Unable to load repositories."));
      const settings = (payload as { settings: GitHubSettingsData }).settings;
      setServerRows(settings.repositories.items);
      setNextCursor(settings.repositories.nextCursor);
      setResultCount(settings.repositories.totalCount);
      setShowAll(true);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to load repositories.");
    } finally {
      setLoadingRepos(false);
    }
  }

  async function loadMoreRepositories() {
    if (!nextCursor || loadingRepos) return;
    setLoadingRepos(true);
    try {
      const params = new URLSearchParams({ limit: "100", cursor: nextCursor, ...(filter.trim() ? { q: filter.trim() } : {}) });
      const response = await fetch(`${apiBase}?${params.toString()}`, { cache: "no-store" });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiError(payload, "Unable to load more repositories."));
      const settings = (payload as { settings: GitHubSettingsData }).settings;
      setServerRows((current) => [...(current ?? data.repositories.items), ...settings.repositories.items]);
      setNextCursor(settings.repositories.nextCursor);
      setResultCount(settings.repositories.totalCount);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Unable to load more repositories.");
    } finally {
      setLoadingRepos(false);
    }
  }

  const indexedCount = data.repositories.indexedCount;
  const shownRows = showAll ? visibleRows : visibleRows.slice(0, 5);
  const countLabel = `Showing ${shownRows.length} of ${shownCount}`;
  const accountConnected = data.connection.state === "CONNECTED";
  const connectionStatus = data.connection.state === "CONNECTED" ? "Connected" : data.connection.state === "NEEDS_RECONNECTION" ? "Needs reconnection" : "Not connected";

  return (
    <div className="settings-page flex h-dvh min-h-screen overflow-hidden text-settings-ink">
      <DashboardSidebar user={user} repositories={sidebarRepositories} selectedRepository={selectedRepository} workspaces={workspaceLinks} collapsed={collapsed} mobileOpen={mobileOpen} architectureHref={`/dashboard/architecture?workspace=${encodeURIComponent(data.workspace.id)}`} onToggleCollapsed={() => setCollapsed((value) => !value)} onCloseMobile={() => setMobileOpen(false)} onSelectRepository={() => undefined} activeItem="settings" settingsActive settingsHref={settingsHref} workspaceName={data.workspace.slug} workspaceId={data.workspace.id} isDemoWorkspace={false} evolutionLayout />
      <div className={`settings-frame flex min-h-0 min-w-0 flex-1 flex-col transition-[margin] duration-200 ${collapsed ? "lg:ml-16" : "lg:ml-[240px]"}`}>
        <DashboardHeader user={user} onOpenSearch={() => setShowSearch(true)} mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-settings-muted hover:bg-settings-prefix focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-settings-accent lg:hidden"><Menu aria-hidden="true" className="h-5 w-5" /></button>} workspaceName={data.workspace.slug} subBreadcrumb="Settings" pageTitle="GitHub" compact compactSearch showAccountControls={false} />
        <SettingsContentLayout previewHref={settingsHref} active="github" workspaceId={data.workspace.id}>
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-8">
            <header className="flex flex-col justify-between gap-4 border-b border-settings-outline pb-4 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-col gap-1">
                <h1 className="font-headline text-[20px] leading-7 font-semibold tracking-[-0.25px] text-settings-ink">GitHub</h1>
                <p className="text-[15px] leading-[22px] text-settings-muted">Connection, repository access and permissions for {data.workspace.name}.</p>
              </div>
              {data.connection.authorizedAppUrl ? <a href={data.connection.authorizedAppUrl} target="_blank" rel="noreferrer" className="settings-action inline-flex shrink-0 items-center gap-1 self-start rounded-md border border-settings-outline bg-settings-surface px-2 py-1 text-[12px] leading-4 font-medium text-settings-ink hover:bg-settings-hover sm:self-auto">Manage on GitHub <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 text-settings-muted" /></a> : null}
            </header>

            <section aria-labelledby="github-connection-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="github-connection-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">Connection</h2>
              {data.connection.pendingDisconnect ? <SettingsBanner tone="amber" action={<button type="button" onClick={startReconnect} disabled={!data.connection.configured || connecting} className="whitespace-nowrap text-[12px] leading-4 font-medium text-settings-banner-amber-ink underline disabled:opacity-50">{connecting ? "Connecting…" : "Reconnect to cancel"}</button>}>
                Workspace GitHub data is scheduled for removal on {formatSettingsDate(data.connection.pendingDisconnect.deleteAfter)}. Reconnect a GitHub account before then to cancel removal.
              </SettingsBanner> : null}
              {data.connection.state === "NEEDS_RECONNECTION" ? <SettingsBanner tone="amber" action={<button type="button" onClick={startReconnect} disabled={!data.connection.configured || connecting} className="whitespace-nowrap text-[12px] leading-4 font-medium text-settings-banner-amber-ink underline disabled:opacity-50">{connecting ? "Connecting…" : "Reconnect"}</button>}>
                GitHub authorization was rejected or expired. Reconnect your own account to refresh repository access.
              </SettingsBanner> : null}
              {!data.connection.configured ? <SettingsBanner tone="amber">GitHub OAuth is not configured on this server. Ask an administrator to configure GitHub OAuth before connecting an account.</SettingsBanner> : null}
              <div className="flex items-center justify-between gap-4">
                <div className="flex min-w-0 items-center gap-2">
                  <span aria-hidden="true" className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-settings-avatar-ink font-headline text-sm font-semibold text-settings-avatar-text ${data.connection.state === "NEEDS_RECONNECTION" ? "opacity-70" : ""}`}>{data.workspace.slug.slice(0, 1).toUpperCase()}</span>
                  <div className="min-w-0">
                    <p className="text-[14px] leading-5 font-semibold text-settings-ink">{data.connection.state === "NOT_CONNECTED" ? "Workspace repository access" : `${data.workspace.name} · Workspace repository access`}</p>
                    <p className="text-[13px] leading-[18px] text-settings-muted">{accountConnected ? "Access reflects the repositories readable by the linked GitHub account." : data.connection.state === "NEEDS_RECONNECTION" ? "Your linked account needs a fresh authorization to verify repository access." : "Connect your own GitHub account to see the workspace repositories you can read."}</p>
                  </div>
                </div>
                <span className={`inline-flex shrink-0 items-center gap-1.5 text-[12px] leading-4 font-medium ${data.connection.state === "NEEDS_RECONNECTION" ? "text-settings-banner-amber-ink" : data.connection.state === "CONNECTED" ? "text-settings-ready-ink" : "text-settings-muted"}`}>
                  <span aria-hidden="true" className={`h-2 w-2 rounded-full ${data.connection.state === "CONNECTED" ? "bg-settings-ready-ink" : data.connection.state === "NEEDS_RECONNECTION" ? "bg-settings-banner-amber-ink" : "bg-settings-muted"}`} />{connectionStatus}
                </span>
              </div>
              {!accountConnected && data.connection.state !== "NEEDS_RECONNECTION" ? <div><button type="button" onClick={startReconnect} disabled={!data.connection.configured || connecting} className="settings-primary-action rounded-md bg-settings-accent px-3 py-1.5 text-[13px] leading-[18px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-45">{connecting ? "Connecting…" : "Connect GitHub"}</button></div> : null}
              <dl className="divide-y divide-settings-outline border-t border-settings-outline">
                {data.connection.connectedAt ? <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-4"><dt className="text-[13px] leading-[18px] text-settings-muted">Connected by</dt><dd className="text-[13px] leading-[18px] text-settings-ink">You · <time dateTime={data.connection.connectedAt} title={formatSettingsDate(data.connection.connectedAt)}>{formatSettingsDate(data.connection.connectedAt)}</time></dd></div> : null}
                <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-4"><dt className="text-[13px] leading-[18px] text-settings-muted">Last synced</dt><dd className="text-[13px] leading-[18px] text-settings-ink">{data.connection.lastSyncedAt ? <time dateTime={data.connection.lastSyncedAt} title={formatSettingsDate(data.connection.lastSyncedAt)}>{formatSettingsRelativeTime(data.connection.lastSyncedAt)}</time> : "No repository sync recorded"}</dd></div>
                <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-4"><dt className="text-[13px] leading-[18px] text-settings-muted">Repository access</dt><dd className="text-[13px] leading-[18px] text-settings-ink">{accountConnected ? "Repositories readable by your GitHub account" : "Connect GitHub to check repository access"}</dd></div>
              </dl>
              {data.connection.state === "CONNECTED" ? <div className="flex flex-col items-start justify-between gap-3 border-t border-settings-outline pt-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 items-center gap-2">
                  <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-settings-avatar text-[12px] leading-4 font-medium text-settings-avatar-ink">{accountInitial(data.connection.login)}</span>
                  <span><span className="block text-[13px] leading-[18px] text-settings-ink">Your GitHub account: <code className="font-rt-mono text-[12px] font-medium">@{data.connection.login}</code></span><span className="block text-[13px] leading-[18px] text-settings-muted">You see only repositories you can read on GitHub.</span></span>
                </div>
                <button type="button" onClick={startReconnect} disabled={!data.connection.configured || connecting} className="text-[13px] leading-[18px] font-medium text-settings-accent hover:underline disabled:opacity-45">{connecting ? "Connecting…" : "Reconnect"}</button>
              </div> : null}
            </section>

            <section aria-labelledby="github-repositories-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <div className="flex flex-col gap-1">
                <h2 id="github-repositories-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">Repository access</h2>
                <p title={data.connection.state === "CONNECTED" ? "Counts reflect the repositories your connected GitHub account can read; another member may see different totals." : undefined} className="text-[13px] leading-[18px] tabular-nums text-settings-muted">{data.connection.state === "CONNECTED" ? <>{data.repositories.totalCount} repositories shared with RepoTapestry · {indexedCount} indexed</> : "Connect GitHub to see repositories available to your account."}</p>
              </div>
              {repoAccessMessage ? <SettingsBanner tone="amber">{repoAccessMessage}</SettingsBanner> : null}
              <div className="overflow-hidden rounded-xl border border-settings-outline bg-settings-surface">
                <div className="flex items-center gap-2 border-b border-settings-outline px-4 py-2">
                  <Search aria-hidden="true" className="h-4 w-4 text-settings-muted" />
                  <label htmlFor="github-repository-filter" className="sr-only">Filter repositories</label>
                  <input id="github-repository-filter" value={filter} onChange={(event) => { setFilter(event.target.value); setShowAll(false); if (serverRows) { setServerRows(null); setNextCursor(data.repositories.nextCursor); setResultCount(data.repositories.totalCount); } }} placeholder="Filter repositories" className="min-w-0 flex-1 border-0 bg-transparent text-[13px] leading-[18px] text-settings-ink outline-none placeholder:text-settings-muted focus-visible:ring-0" />
                  {loadingRepos ? <Activity aria-hidden="true" className="h-4 w-4 animate-pulse text-settings-accent" /> : null}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[620px] border-collapse text-left">
                    <thead className="border-b border-settings-outline bg-settings-table-head text-settings-muted"><tr><th scope="col" className="px-4 py-1 text-[12px] leading-4 font-medium">Repository</th><th scope="col" className="px-4 py-1 text-[12px] leading-4 font-medium">Visibility</th><th scope="col" className="px-4 py-1 text-[12px] leading-4 font-medium">Default branch</th><th scope="col" className="px-4 py-1 text-right text-[12px] leading-4 font-medium">Index status</th></tr></thead>
                    <tbody className="divide-y divide-settings-outline">
                      {shownRows.length ? shownRows.map((repository) => <tr key={repository.id} tabIndex={0} className="h-11 outline-none focus-visible:bg-settings-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-settings-accent">
                        <td className="px-4 py-2 font-rt-mono text-[12px] leading-4 font-medium text-settings-ink">{repository.fullName}</td>
                        <td className="px-4 py-2 text-[13px] leading-[18px] text-settings-muted">{repository.visibility === "INTERNAL" ? "Internal" : repository.visibility === "PUBLIC" ? "Public" : "Private"}</td>
                        <td className="px-4 py-2 font-rt-mono text-[12px] leading-4 text-settings-muted">{repository.defaultBranch}</td>
                        <td className="px-4 py-2 text-right">{statusBadge(repository)}</td>
                      </tr>) : <tr><td colSpan={4} className="px-4 py-8 text-center text-[13px] leading-[18px] text-settings-muted">{data.connection.state === "CONNECTED" ? "No readable repositories match this filter." : "No repositories to show."}</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-settings-outline px-4 py-2 text-[13px] leading-[18px] text-settings-muted">
                  <span aria-live="polite">{countLabel}</span>
                  {data.repositories.allItems ? (shownRows.length < visibleRows.length ? <button type="button" onClick={() => setShowAll(true)} className="text-[12px] leading-4 font-medium text-settings-accent hover:underline">Show all</button> : null) : nextCursor || !showAll ? <button type="button" onClick={showAll ? loadMoreRepositories : loadAllRepositories} disabled={loadingRepos} className="text-[12px] leading-4 font-medium text-settings-accent hover:underline disabled:opacity-45">{loadingRepos ? "Loading…" : showAll ? "Load more" : "Show all"}</button> : null}
                </div>
              </div>
              <p className="flex flex-wrap items-center gap-x-1 text-[13px] leading-[18px] text-settings-muted">
                {data.connection.authorizedAppUrl ? <><a href={data.connection.authorizedAppUrl} target="_blank" rel="noreferrer" className="font-medium text-settings-accent hover:underline">Missing a repository?</a><span>Review or revoke this OAuth app’s authorization on GitHub. Repository visibility also depends on your granted scopes and organization policies.</span></> : <span>Missing a repository? Repository visibility depends on your granted OAuth scopes and organization policies. Configure GitHub OAuth to open its authorization settings.</span>}
              </p>
            </section>

            <section aria-labelledby="github-permissions-heading" className="flex flex-col gap-4 border-b border-settings-outline pb-6">
              <h2 id="github-permissions-heading" className="font-title text-[16px] leading-6 font-semibold tracking-[-0.1px]">Permissions</h2>
              {data.permissions.broaderThanReadOnly ? <SettingsBanner tone="amber"><span>This OAuth grant includes broader access than RepoTapestry uses. A read-only GitHub App migration is deferred.</span></SettingsBanner> : null}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-left text-[13px] leading-[18px]">
                  <thead><tr className="border-b border-settings-outline text-settings-muted"><th scope="col" className="px-0 py-1 text-[12px] leading-4 font-medium">OAuth scope</th><th scope="col" className="px-4 py-1 text-[12px] leading-4 font-medium">Grant</th><th scope="col" className="px-4 py-1 text-[12px] leading-4 font-medium">Why it is needed</th></tr></thead>
                  <tbody className="divide-y divide-settings-outline">
                    {data.connection.scopes.length ? data.connection.scopes.map((scope) => <tr key={scope}><td className="px-0 py-2 font-rt-mono text-[12px] leading-4 text-settings-ink">{scope}</td><td className="px-4 py-2 font-rt-mono text-[12px] leading-4 text-settings-muted">Granted</td><td className="px-4 py-2 text-settings-muted">{describeGitHubScope(scope)}</td></tr>) : <tr><td colSpan={3} className="px-0 py-2 text-settings-muted">{accountConnected ? "GitHub did not report stored OAuth scopes for this account." : "Connect GitHub to view the scopes reported for your account."}</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-col gap-1 text-[13px] leading-[18px] text-settings-muted">
                <p>Repository access is limited by your GitHub authorization and the permissions of the connected GitHub account. RepoTapestry does not receive a GitHub App installation grant through this OAuth connection.</p>
                <a href={`/dashboard/settings/ai-data?workspace=${encodeURIComponent(data.workspace.id)}`} className="w-fit text-[12px] leading-4 font-medium text-settings-accent hover:underline">How your source code is stored and processed</a>
              </div>
            </section>

            <section aria-labelledby="github-disconnect-heading" className="flex flex-col gap-2">
              <h2 id="github-disconnect-heading" className="text-[14px] leading-5 font-medium text-settings-ink">Disconnect GitHub</h2>
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-settings-danger-outline bg-settings-surface p-4 sm:flex-row sm:items-center">
                <div className="flex max-w-[512px] flex-col gap-1">
                  <p className="text-[13px] leading-[18px] text-settings-muted">Removes this workspace&apos;s GitHub connection. Indexed repositories, code search content, graphs and saved investigations built from them are deleted after 7 days unless you reconnect.</p>
                  {!canDisconnect ? <p className="text-[12px] leading-4 text-settings-muted">Only workspace owners can disconnect GitHub for the workspace.</p> : null}
                </div>
                {canDisconnect ? <button type="button" onClick={() => setDisconnectOpen(true)} disabled={Boolean(data.connection.pendingDisconnect)} className="settings-danger-action shrink-0 rounded-md border border-settings-danger-button-outline bg-settings-surface px-2 py-1 text-[12px] leading-4 font-medium text-settings-danger-text transition-colors hover:bg-settings-danger-hover disabled:cursor-not-allowed disabled:opacity-45">{data.connection.pendingDisconnect ? "Disconnect scheduled" : "Disconnect…"}</button> : null}
              </div>
            </section>
          </div>
        </SettingsContentLayout>
      </div>
      <DashboardSearchDialog open={showSearch} onClose={() => setShowSearch(false)} onChoose={handleSearchChoose} repositoryResults={searchRepositories} investigationResults={[]} symbolResults={[]} settingsHref={settingsHref} />
      <SettingsActionModal open={disconnectOpen} title="Disconnect GitHub" onClose={() => { if (!disconnecting) { setDisconnectOpen(false); setDisconnectText(""); } }} footer={<><button type="button" disabled={disconnecting} onClick={() => { setDisconnectOpen(false); setDisconnectText(""); }} className="settings-action rounded-md border border-settings-outline px-4 py-1 text-[12px] leading-4 font-medium text-settings-muted hover:bg-settings-hover">Cancel</button><button type="button" disabled={disconnecting || disconnectText !== data.workspace.slug} onClick={() => void scheduleDisconnect()} className="settings-danger-solid rounded-md border px-4 py-1 text-[12px] leading-4 font-medium text-white disabled:cursor-not-allowed disabled:opacity-45">{disconnecting ? "Scheduling…" : "Disconnect"}</button></>}>
        <p className="text-[13px] leading-[18px] text-settings-muted">GitHub repositories and their indexed code, graphs, search content, snapshots and saved investigations in this workspace will be deleted after seven days.</p>
        <p className="text-[13px] leading-[18px] text-settings-muted">The workspace, its audit history and each member&apos;s personal GitHub account stay. Reconnecting within seven days cancels the scheduled deletion.</p>
        <SettingsConfirmByTyping id="confirm-github-disconnect" label={<>Type <code className="font-rt-mono text-[12px] leading-4">{data.workspace.slug}</code> to confirm.</>} expected={data.workspace.slug} value={disconnectText} onChange={setDisconnectText} />
      </SettingsActionModal>
      <SettingsToast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
