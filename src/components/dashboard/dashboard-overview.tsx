"use client";

import { aiProviderStatusMessage, type AiProviderStatus } from "@/lib/ai/status";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Menu, Settings2 } from "lucide-react";
import { GitHubConnectionSection, type GitHubConnectionStatusView, type GitHubOAuthFeedback } from "@/components/integrations/github-connection-section";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { DashboardContextNotice, DashboardInsights, InvestigationComposer, RecentInvestigations, RepositoryList } from "@/components/dashboard/dashboard-content";
import { DashboardHeader, DashboardSearchDialog, type DashboardSearchSelection, type DashboardUser } from "@/components/dashboard/dashboard-header";
import type { DashboardInvestigation, DashboardNotification, DashboardRepository } from "@/components/dashboard/dashboard-data";
import { DashboardSidebar, type DashboardWorkspaceLink } from "@/components/dashboard/dashboard-sidebar";

export function DashboardOverview({
  user,
  workspaces,
  githubStatus,
  githubFeedback,
  fontClassName,
  initialQuestion = "",
  repositories,
  investigations,
  notifications,
  workspaceId,
  workspaceName,
  aiStatus,
  aiEnabled = true,
}: {
  user: DashboardUser;
  workspaces: readonly DashboardWorkspaceLink[];
  githubStatus: GitHubConnectionStatusView;
  githubFeedback: GitHubOAuthFeedback | null;
  fontClassName: string;
  initialQuestion?: string;
  repositories: readonly DashboardRepository[];
  investigations: readonly DashboardInvestigation[];
  notifications: readonly DashboardNotification[];
  workspaceId?: string;
  workspaceName: string;
  aiStatus: AiProviderStatus;
  aiEnabled?: boolean;
}) {
  const aiConfigured = aiStatus === "configured" || aiStatus === "operational";
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [selectedRepositoryId, setSelectedRepositoryId] = useState(repositories[0]?.id ?? "");
  const [selectedBranch, setSelectedBranch] = useState(repositories[0]?.branch ?? "");
  const [question, setQuestion] = useState(initialQuestion);
  const [composerMessage, setComposerMessage] = useState<string | null>(null);
  const [isInvestigating, setIsInvestigating] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedInvestigationId, setSelectedInvestigationId] = useState<string | null>(null);
  const [rerunState, setRerunState] = useState<"idle" | "opening" | "opened">("idle");

  const selectedRepository = useMemo(
    () => repositories.find((repository) => repository.id === selectedRepositoryId) ?? repositories[0] ?? null,
    [selectedRepositoryId, repositories],
  );
  const changedInvestigations = investigations.filter((investigation) => investigation.evidenceChanged);
  const architectureHref = workspaceId
    ? `/dashboard/architecture?workspace=${encodeURIComponent(workspaceId)}${selectedRepository ? `&repo=${encodeURIComponent(selectedRepository.fullName)}` : ""}`
    : "/dashboard/architecture";

  useEffect(() => {
    function onGlobalKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === "Escape") setMobileSidebarOpen(false);
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, []);

  function selectRepository(repository: DashboardRepository) {
    setSelectedRepositoryId(repository.id);
    setSelectedBranch(repository.branch);
    setComposerMessage(null);
  }

  function selectRepositoryById(repositoryId: string) {
    const repository = repositories.find((item) => item.id === repositoryId);
    if (repository) selectRepository(repository);
  }

  function focusComposer() {
    setFocusSignal((current) => current + 1);
    window.requestAnimationFrame(() => {
      document.getElementById("investigation-composer")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  function openInvestigationComposer() {
    if (!selectedRepository) setComposerMessage("Connect a repository before starting an investigation.");
    else if (!question.trim()) setComposerMessage("Enter a question to investigate this repository.");
    focusComposer();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!aiEnabled) {
      setComposerMessage("AI Investigations are turned off for this workspace. Saved reports stay readable; new investigations and follow-ups are paused.");
      return;
    }
    if (selectedRepository?.aiExcluded) {
      setComposerMessage("This repository is excluded from AI Investigations.");
      return;
    }
    if (!selectedRepository) {
      setComposerMessage("Connect a repository before starting an investigation.");
      return;
    }
    if (!question.trim()) {
      setComposerMessage("Enter a question to start an investigation.");
      return;
    }
    setIsInvestigating(true);
    setComposerMessage("Starting an evidence-backed investigation…");
    try {
      const response = await fetch("/api/investigations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repo: selectedRepository.fullName, question: question.trim(), ref: selectedBranch || undefined, idempotencyKey: crypto.randomUUID() }),
      });
      const payload = await response.json() as { investigation?: { id: string }; error?: { message?: string } };
      if (!response.ok || !payload.investigation?.id) {
        setComposerMessage(payload.error?.message ?? "The investigation could not be started.");
        return;
      }
      router.push(`/dashboard/investigations/${encodeURIComponent(payload.investigation.id)}`);
    } catch {
      setComposerMessage("Network error while starting the investigation. Try again.");
    } finally {
      setIsInvestigating(false);
    }
  }

  function selectInvestigation(investigation: DashboardInvestigation) {
    router.push(`/dashboard/investigations/${encodeURIComponent(investigation.id)}`);
    const repository = repositories.find((item) => item.fullName === investigation.repository);
    if (repository) selectRepository(repository);
    setQuestion(investigation.question);
    setSelectedInvestigationId(investigation.id);
  }

  async function runEvidenceAgain(investigationId = changedInvestigations[0]?.id) {
    const investigation = investigations.find((item) => item.id === investigationId);
    if (!investigation) return;
    setRerunState("opening");
    try {
      const response = await fetch(`/api/investigations/${encodeURIComponent(investigation.id)}/rerun`, { method: "POST" });
      const payload = await response.json() as { investigation?: { id: string }; error?: { message?: string } };
      if (!response.ok || !payload.investigation?.id) {
        setComposerMessage(payload.error?.message ?? "The investigation could not be rerun.");
        setRerunState("idle");
        return;
      }
      setRerunState("opened");
      router.push(`/dashboard/investigations/${encodeURIComponent(payload.investigation.id)}`);
    } catch {
      setComposerMessage("Network error while rerunning this investigation.");
      setRerunState("idle");
    }
  }

  function handleSearchSelection(selection: DashboardSearchSelection) {
    selectRepositoryById(selection.repositoryId);
    if (selection.question) {
      setQuestion(selection.question);
      const investigation = investigations.find((item) => item.question === selection.question);
      setSelectedInvestigationId(investigation?.id ?? null);
      if (investigation) router.push(`/dashboard/investigations/${encodeURIComponent(investigation.id)}`);
      else {
        const repository = repositories.find((item) => item.id === selection.repositoryId);
        if (repository) router.push(`/dashboard/investigations?repo=${encodeURIComponent(repository.fullName)}&q=${encodeURIComponent(selection.question)}`);
      }
    }
  }

  return (
    <div className={`dashboard-page min-h-screen bg-[#f7f7fb] text-[#1b1b24] ${fontClassName}`}>
      <DashboardSidebar
        user={user}
        repositories={repositories}
        selectedRepository={selectedRepository}
        workspaces={workspaces}
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        isDemoWorkspace={false}
        investigationsHref={workspaceId ? `/dashboard/investigations?workspace=${encodeURIComponent(workspaceId)}` : "/dashboard/investigations"}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        architectureHref={architectureHref}
        onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectRepository={(repository) => selectRepositoryById(repository.id)}
      />

      <div className={`min-h-screen transition-[padding] duration-200 ${sidebarCollapsed ? "lg:pl-16" : "lg:pl-[300px]"}`}>
        <DashboardHeader
          user={user}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenEvidence={() => void runEvidenceAgain()}
          workspaceName={workspaceName}
          notifications={notifications}
          mobileMenuButton={<button type="button" aria-label="Open navigation" onClick={() => setMobileSidebarOpen(true)} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#626278] transition-colors hover:bg-[#f0eff7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3730d5] lg:hidden"><Menu aria-hidden="true" className="h-5 w-5" /></button>}
        />

        <main className="px-5 pb-12 pt-10 sm:px-8 xl:px-[50px]">
          <div className="grid min-w-0 grid-cols-1 gap-8 xl:grid-cols-[minmax(0,2.08fr)_minmax(420px,1fr)] xl:gap-10">
            <div className="min-w-0">
              <DashboardContextNotice changedCount={changedInvestigations.length} />
              {selectedRepository ? <InvestigationComposer
                repositories={repositories}
                selectedRepository={selectedRepository}
                selectedBranch={selectedBranch || selectedRepository.branch}
                question={question}
                message={composerMessage ?? (!aiEnabled ? "AI Investigations are turned off for this workspace. Saved reports stay readable; new investigations and follow-ups are paused." : selectedRepository.aiExcluded ? "This repository is excluded from AI Investigations." : aiProviderStatusMessage(aiStatus))}
                isRunning={isInvestigating}
                aiConfigured={aiConfigured}
                aiEnabled={aiEnabled}
                repositoryExcluded={selectedRepository.aiExcluded ?? false}
                focusSignal={focusSignal}
                architectureHref={architectureHref}
                onQuestionChange={(value) => { setQuestion(value); setComposerMessage(null); }}
                onSelectRepository={selectRepositoryById}
                onSelectBranch={setSelectedBranch}
                onSubmit={handleSubmit}
              /> : <div id="investigation-composer" className="mb-8 rounded-2xl border border-dashed border-[#d9d8e5] bg-white p-6 text-sm text-[#626278]">Connect a repository from <Link href="/workspaces" className="font-medium text-[#3029c9] hover:underline">Workspaces</Link> before starting an investigation.</div>}
              <RepositoryList
                repositories={repositories}
                selectedRepositoryId={selectedRepositoryId}
                architectureHref={architectureHref}
                onSelectRepository={selectRepository}
                onUseInComposer={(repository) => {
                  selectRepository(repository);
                  setComposerMessage(`${repository.fullName} selected.`);
                  openInvestigationComposer();
                }}
              />
              <RecentInvestigations investigations={investigations} selectedInvestigationId={selectedInvestigationId} onSelect={selectInvestigation} />
            </div>

            <DashboardInsights repositories={repositories} changedInvestigations={changedInvestigations} onRunAgain={(id) => void runEvidenceAgain(id)} rerunState={rerunState} />
          </div>

          <section id="workspace-settings" className="mt-10 scroll-mt-24" aria-labelledby="workspace-settings-heading">
            <details className="group overflow-hidden rounded-2xl border border-[#e1e0ed] bg-white shadow-[0_2px_5px_rgba(27,27,36,0.035)]">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 marker:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3730d5] [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-2"><Settings2 aria-hidden="true" className="h-4 w-4 text-[#6a697f]" /><span id="workspace-settings-heading" className="text-sm font-semibold text-[#252532]">GitHub integration &amp; workspace access</span></span>
                <span className="text-xs text-[#75748a] group-open:hidden">Show settings</span><span className="hidden text-xs text-[#75748a] group-open:inline">Hide settings</span>
              </summary>
              <div className="space-y-5 border-t border-[#e9e8f0] bg-[#fbfaff] p-4 sm:p-6">
                <GitHubConnectionSection initialStatus={githubStatus} initialFeedback={githubFeedback} />
                <section className="rounded-2xl border border-[#e1e0ed] bg-white p-5">
                  <h3 className="text-sm font-semibold text-[#252532]">What is sent to the AI provider</h3>
                  <p className="mt-1.5 text-xs leading-5 text-[#626178]">
                    RepoTapestry sends your question and bounded code snippets from indexed files to your configured AI provider (up to 12 files, 1,200 lines, or about 40 KB). Environment and key files are excluded by path; other retrieved source code may contain sensitive information. Data retention and model training follow your provider&apos;s terms. Review your provider&apos;s data policy before running an investigation.
                  </p>
                </section>
                <section className="rounded-2xl border border-[#e1e0ed] bg-white p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-semibold text-[#252532]">Your workspaces</h3><p className="mt-1 text-xs text-[#6c6b80]">Workspace membership and repository management remain available on their existing pages.</p></div><Link href="/workspaces" className="rounded-full border border-[#e0dfeb] px-4 py-2 text-xs font-medium text-[#3730d5] hover:bg-[#f7f6ff]">Manage workspaces</Link></div>
                  {workspaces.length ? <ul className="mt-4 grid gap-2 sm:grid-cols-2">{workspaces.map((workspace) => <li key={workspace.id}><Link href={`/workspaces/${workspace.id}`} className="flex items-center justify-between gap-3 rounded-xl border border-[#e7e6ef] bg-white px-4 py-3 text-sm hover:border-[#cac8df]"><span className="truncate font-medium text-[#2b2b38]">{workspace.name}</span><span className="text-xs text-[#77768c]">{workspace.role}</span></Link></li>)}</ul> : <p className="mt-4 rounded-xl border border-dashed border-[#d8d7e4] p-4 text-sm text-[#6d6c82]">No workspaces yet. Create one to connect real repositories.</p>}
                </section>
                <div className="flex justify-end"><SignOutButton /></div>
              </div>
            </details>
          </section>
        </main>
      </div>

      <DashboardSearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onChoose={handleSearchSelection}
        repositoryResults={repositories.map((repository) => ({ id: repository.id, owner: repository.owner, name: repository.name, fullName: repository.fullName, branch: repository.branch, commit: repository.commit, files: repository.files }))}
        investigationResults={investigations}
        symbolResults={[]}
      />
    </div>
  );
}
