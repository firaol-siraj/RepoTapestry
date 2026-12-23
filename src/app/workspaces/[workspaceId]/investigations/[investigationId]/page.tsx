import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUserId } from "@/lib/auth-session";
import { isServiceError } from "@/lib/services/errors";
import { getInvestigationForWorkspace } from "@/lib/services/investigation-service";

export const metadata: Metadata = {
  title: "Investigation | RepoTapestry",
  description: "Saved investigation messages and source evidence.",
};

interface InvestigationPageProps {
  params: Promise<{ workspaceId: string; investigationId: string }>;
}

function formatWhen(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

async function InvestigationContent({ params }: InvestigationPageProps) {
  const userId = await requireAuthenticatedUserId("/sign-in");
  const { workspaceId, investigationId } = await params;

  let investigation;
  let loadError: string | null = null;
  try {
    investigation = await getInvestigationForWorkspace(userId, workspaceId, investigationId);
  } catch (error) {
    loadError = isServiceError(error) ? error.message : "Unable to load this investigation.";
  }

  // New pipeline reports share the canonical dashboard UI. Keep legacy saved
  // message threads readable here until their message history is migrated.
  if (investigation && investigation.messages.length === 0) {
    redirect(`/dashboard/investigations/${encodeURIComponent(investigationId)}`);
  }

  if (loadError || !investigation) {
    return (
      <div className="rounded-2xl border border-[#e5e3ee] bg-white p-8 text-center shadow-[0_1px_2px_rgba(20,19,31,0.04)]">
        <h2 className="text-lg font-semibold text-[#14131f]">Investigation unavailable</h2>
        <p className="mt-2 text-sm text-[#5d5c70]">{loadError ?? "Unable to load this investigation."}</p>
        <Link href={`/dashboard/repositories?workspace=${encodeURIComponent(workspaceId)}`} className="mt-5 inline-flex rounded-full bg-[#2a2fc9] px-4 py-2 text-sm font-medium text-white hover:bg-[#2226ca]">
          Back to repositories
        </Link>
      </div>
    );
  }

  const evidenceCount = investigation.messages.reduce((count, message) => count + message.evidence.length, 0);

  return (
    <article className="rounded-2xl border border-[#e5e3ee] bg-white shadow-[0_1px_2px_rgba(20,19,31,0.04)]">
      <header className="border-b border-[#e5e3ee] px-5 py-5 sm:px-7">
        <p className="font-rt-mono text-xs text-[#5d5c70]">{investigation.repositoryFullName}</p>
        <h2 className="mt-2 font-headline text-2xl font-semibold tracking-[-0.03em] text-[#14131f]">{investigation.title}</h2>
        <p className="mt-2 text-sm text-[#5d5c70]">
          {investigation.status.toLowerCase()} · {evidenceCount} evidence {evidenceCount === 1 ? "source" : "sources"} · updated {formatWhen(investigation.updatedAt)}
        </p>
      </header>
      {investigation.messages.length ? (
        <ol className="divide-y divide-[#eeedf4]">
          {investigation.messages.map((message) => (
            <li key={message.id} className="px-5 py-5 sm:px-7">
              <p className="text-[11px] font-semibold uppercase tracking-[0.11em] text-[#5d5c70]">{message.role.toLowerCase()} · {formatWhen(message.createdAt)}</p>
              <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-[#14131f]">{message.content}</p>
              {message.evidence.length ? (
                <ul className="mt-4 space-y-3">
                  {message.evidence.map((evidence) => (
                    <li key={evidence.id} className="rounded-xl border border-[#e5e3ee] bg-[#f7f7fa] px-4 py-3">
                      <p className="font-rt-mono text-xs text-[#14131f]">
                        {evidence.filePath}
                        {evidence.startLine ? `:${evidence.startLine}${evidence.endLine && evidence.endLine !== evidence.startLine ? `–${evidence.endLine}` : ""}` : ""}
                      </p>
                      {evidence.relevanceReason ? <p className="mt-1 text-xs text-[#5d5c70]">{evidence.relevanceReason}</p> : null}
                      {evidence.excerpt ? <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-rt-mono text-xs leading-5 text-[#14131f]">{evidence.excerpt}</pre> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="px-5 py-8 text-sm text-[#5d5c70] sm:px-7">This investigation has no saved messages.</p>
      )}
    </article>
  );
}

export default function InvestigationPage({ params }: InvestigationPageProps) {
  return (
    <div className="min-h-screen bg-[#f7f7fa] px-4 py-8 text-[#14131f] sm:px-8">
      <div className="mx-auto max-w-3xl">
        <header className="mb-6">
          <div className="flex flex-wrap items-center gap-2 text-sm text-[#5d5c70]">
            <Link href="/dashboard" className="hover:text-[#14131f]">Dashboard</Link>
            <span>/</span>
            <Suspense fallback={<span className="font-medium text-[#14131f]">Repositories</span>}>
              <InvestigationBackLink params={params} />
            </Suspense>
          </div>
          <h1 className="mt-2 font-headline text-3xl font-semibold tracking-[-0.03em]">Investigation</h1>
        </header>
        <Suspense fallback={<div className="rounded-2xl border border-[#e5e3ee] bg-white p-8 text-sm text-[#5d5c70]">Loading investigation…</div>}>
          <InvestigationContent params={params} />
        </Suspense>
      </div>
    </div>
  );
}

async function InvestigationBackLink({ params }: InvestigationPageProps) {
  const { workspaceId } = await params;
  return (
    <Link href={`/dashboard/repositories?workspace=${encodeURIComponent(workspaceId)}`} className="font-medium text-[#14131f] hover:text-[#2a2fc9]">
      Repositories
    </Link>
  );
}
