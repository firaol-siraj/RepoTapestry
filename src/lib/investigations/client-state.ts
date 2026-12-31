import type {
  InvestigationHistoryItem,
  InvestigationReportView,
  InvestigationRunStatus,
} from "./types";

const RUNNING_STATUSES = new Set<InvestigationRunStatus>([
  "QUEUED",
  "RETRIEVING",
  "REASONING",
  "VERIFYING",
]);

export function isInvestigationRunning(status?: InvestigationRunStatus | null): boolean {
  return Boolean(status && RUNNING_STATUSES.has(status));
}

export function buildPendingInvestigationReport(input: {
  id: string;
  workspaceId: string;
  repo: string;
  branch?: string;
  question: string;
  scope?: string | null;
  parentId?: string | null;
  now?: string;
}): InvestigationReportView {
  const timestamp = input.now ?? new Date().toISOString();
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    repositoryId: "",
    repo: input.repo,
    branch: input.branch ?? "main",
    commit: null,
    question: input.question,
    scope: input.scope ?? null,
    parentId: input.parentId ?? null,
    status: "QUEUED",
    stage: "queued",
    retrievedFileCount: 0,
    retrievedLineCount: 0,
    modelProvider: null,
    modelName: null,
    errorMessage: null,
    evidenceChanged: false,
    createdAt: timestamp,
    updatedAt: timestamp,
    shortAnswer: [],
    steps: [],
    markers: [],
    citations: [],
    suggestedFollowUps: [],
    searchesRun: [],
  };
}

/** Ignore delayed responses or events that belong to a different investigation. */
export function acceptInvestigationUpdate(
  activeReportId: string | null | undefined,
  incoming: InvestigationReportView | null | undefined,
): InvestigationReportView | null {
  if (!activeReportId || !incoming || incoming.id !== activeReportId) return null;
  return incoming;
}

export function resolveReportSelection(
  report: InvestigationReportView | null,
  preferredCiteIndex?: number,
  preferredStepId?: string,
): { activeCiteIndex: number; activeStepId: string } {
  if (!report) return { activeCiteIndex: 0, activeStepId: "" };
  const activeCiteIndex =
    preferredCiteIndex && report.citations.some((citation) => citation.index === preferredCiteIndex)
      ? preferredCiteIndex
      : (report.citations[0]?.index ?? 0);
  const activeStepId =
    preferredStepId && report.steps.some((step) => step.id === preferredStepId)
      ? preferredStepId
      : (report.steps[0]?.id ?? "");
  return { activeCiteIndex, activeStepId };
}

export function shouldSyncInvestigationUrl(pathname: string, reportId: string): boolean {
  return pathname === `/dashboard/investigations/${encodeURIComponent(reportId)}`;
}

export function upsertInvestigationHistory(
  history: readonly InvestigationHistoryItem[],
  report: InvestigationReportView,
): InvestigationHistoryItem[] {
  const entry: InvestigationHistoryItem = {
    id: report.id,
    workspaceId: report.workspaceId,
    repositoryId: report.repositoryId || undefined,
    parentId: report.parentId,
    question: report.question,
    repo: report.repo,
    branch: report.branch,
    commit: report.commit,
    status: report.status,
    evidenceChanged: report.evidenceChanged,
    evidenceCount: report.citations.length,
    updatedAt: report.updatedAt,
  };
  return [entry, ...history.filter((item) => item.id !== report.id)];
}
