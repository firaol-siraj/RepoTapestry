"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { linkSocial, unlinkAccount } from "@/lib/auth-client";

export interface GitHubAccountView {
  readonly id: string;
  readonly scopes: readonly string[];
  readonly connectedAt: string;
  readonly updatedAt: string;
}

export interface GitHubConnectionStatusView {
  readonly configured: boolean;
  readonly connected: boolean;
  readonly canDisconnect: boolean;
  readonly account: GitHubAccountView | null;
}

export interface GitHubOAuthFeedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

interface GitHubConnectionSectionProps {
  initialStatus: GitHubConnectionStatusView;
  initialFeedback?: GitHubOAuthFeedback | null;
}

export function GitHubConnectionSection({
  initialStatus,
  initialFeedback = null,
}: GitHubConnectionSectionProps) {
  const router = useRouter();
  const [status, setStatus] =
    useState<GitHubConnectionStatusView>(initialStatus);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(
    initialFeedback?.kind === "error" ? initialFeedback.message : null,
  );
  const [success, setSuccess] = useState<string | null>(
    initialFeedback?.kind === "success" ? initialFeedback.message : null,
  );

  const isBusy = isRefreshing || isConnecting || isDisconnecting;

  async function refreshStatus(): Promise<void> {
    setIsRefreshing(true);
    try {
      const response = await fetch("/api/integrations/github/status", {
        method: "GET",
        cache: "no-store",
      });
      const payload = (await response.json()) as {
        github?: GitHubConnectionStatusView;
        error?: { message?: string };
      };

      if (!response.ok || !payload.github) {
        setError(
          payload.error?.message ?? "Unable to refresh GitHub connection status.",
        );
        return;
      }

      setStatus(payload.github);
    } catch {
      setError("Unable to refresh GitHub connection status.");
    } finally {
      setIsRefreshing(false);
    }
  }

  async function handleConnect(): Promise<void> {
    setError(null);
    setSuccess(null);

    if (!status.configured) {
      setError(
        "GitHub OAuth is not configured on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to enable linking.",
      );
      return;
    }

    setIsConnecting(true);

    try {
      const result = await linkSocial({
        provider: "github",
        callbackURL: "/dashboard?github=connected",
        errorCallbackURL: "/dashboard?github=error",
      });

      if (result?.error) {
        setError(
          result.error.message || "Failed to start GitHub account linking.",
        );
        setIsConnecting(false);
        return;
      }

      if (result?.data?.url && result.data.redirect === false) {
        window.location.assign(result.data.url);
      }
    } catch {
      setError("An unexpected error occurred while starting GitHub linking.");
      setIsConnecting(false);
    }
  }

  async function handleDisconnect(): Promise<void> {
    if (!status.account) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsDisconnecting(true);

    try {
      const result = await unlinkAccount({
        accountId: status.account.id,
      });

      if (result?.error) {
        const isFreshSessionError =
          result.error.code === "SESSION_NOT_FRESH" ||
          result.error.status === 403;

        setError(
          isFreshSessionError
            ? "For your security, please sign out and sign back in before disconnecting GitHub."
            : result.error.message || "Failed to disconnect GitHub account.",
        );
        return;
      }

      await refreshStatus();
      setSuccess("GitHub account disconnected.");
      router.replace("/dashboard");
    } catch {
      setError("An unexpected error occurred while disconnecting GitHub.");
    } finally {
      setIsDisconnecting(false);
    }
  }

  return (
    <section
      aria-labelledby="github-connection-heading"
      className="rounded-2xl border border-[#26354A] bg-[#0B1628] p-5 shadow-xl shadow-black/10 sm:p-7"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h2
              id="github-connection-heading"
              className="text-lg font-semibold tracking-tight text-[#E2EAF8]"
            >
              GitHub Integration
            </h2>
            <span
              className={
                status.connected
                  ? "inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2.5 py-0.5 text-xs font-medium text-emerald-200"
                  : "inline-flex items-center rounded-full border border-[#34445A] bg-[#111F33] px-2.5 py-0.5 text-xs font-medium text-[#B8C5D8]"
              }
            >
              {status.connected ? "Connected" : "Not connected"}
            </span>
          </div>
          <p className="mt-1 text-sm text-[#A7B6CA]">
            Link your GitHub account to this RepoTapestry profile.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!status.connected ? (
            <button
              type="button"
              onClick={handleConnect}
              disabled={isBusy || !status.configured}
              className="rounded-lg bg-[#38BDF8] px-4 py-2.5 text-sm font-semibold text-[#062033] transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isConnecting ? "Connecting..." : "Connect GitHub"}
            </button>
          ) : status.canDisconnect ? (
            <button
              type="button"
              onClick={handleDisconnect}
              disabled={isBusy}
              className="rounded-lg border border-[#34445A] bg-[#111F33] px-4 py-2.5 text-sm font-medium text-[#D7E2F3] transition hover:border-[#5A718F] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isDisconnecting ? "Disconnecting..." : "Disconnect"}
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          aria-live="polite"
          className="mt-4 rounded-lg border border-rose-500/30 bg-rose-950/30 px-3.5 py-2.5 text-sm text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {success ? (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3.5 py-2.5 text-sm text-emerald-200"
        >
          {success}
        </div>
      ) : null}

      {!status.configured && !status.connected ? (
        <p className="mt-4 text-xs text-[#93A2B7]">
          GitHub OAuth is currently unavailable because{" "}
          <code className="font-mono">GITHUB_CLIENT_ID</code> and{" "}
          <code className="font-mono">GITHUB_CLIENT_SECRET</code> are not
          configured.
        </p>
      ) : null}

      {status.connected && status.account ? (
        <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-[#26354A] pt-5 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-[#8191A8]">Connected</dt>
            <dd className="mt-1 text-[#D7E2F3]">
              {new Date(status.account.connectedAt).toLocaleString()}
            </dd>
          </div>
          <div>
            <dt className="text-[#8191A8]">Granted Scopes</dt>
            <dd className="mt-1 font-mono text-xs text-[#D7E2F3]">
              {status.account.scopes.length > 0
                ? status.account.scopes.join(", ")
                : "default"}
            </dd>
          </div>
        </dl>
      ) : null}

      {status.connected && !status.canDisconnect ? (
        <p className="mt-4 text-xs text-[#93A2B7]">
          GitHub is currently your only sign-in method and cannot be
          disconnected.
        </p>
      ) : null}
    </section>
  );
}
