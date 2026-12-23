"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type AcceptedInvitation = { workspaceId: string; landingPage: string };

const LANDING_PATHS: Record<string, string> = {
  OVERVIEW: "/dashboard",
  REPOSITORIES: "/dashboard/repositories",
  CODE_SEARCH: "/dashboard/search",
  ARCHITECTURE: "/dashboard/architecture",
  EVOLUTION: "/dashboard/evolution",
  INVESTIGATIONS: "/dashboard/investigations",
};

export function InvitationAccept({ token }: { token: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function accept() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/invitations/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = payload && typeof payload === "object" && "error" in payload && payload.error && typeof payload.error === "object" && "message" in payload.error && typeof payload.error.message === "string"
          ? payload.error.message
          : "This invitation could not be accepted.";
        throw new Error(message);
      }
      const accepted = payload as AcceptedInvitation;
      const landing = LANDING_PATHS[accepted.landingPage] ?? "/dashboard";
      router.replace(`${landing}?workspace=${encodeURIComponent(accepted.workspaceId)}`);
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This invitation could not be accepted.");
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    <p className="text-sm leading-6 text-zinc-600">Accept this invitation with the account that received it.</p>
    {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</p> : null}
    <button type="button" disabled={busy} onClick={() => void accept()} className="flex w-full items-center justify-center rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-60">{busy ? "Accepting invitation…" : "Accept invitation"}</button>
  </div>;
}
