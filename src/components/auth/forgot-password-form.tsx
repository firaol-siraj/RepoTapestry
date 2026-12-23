"use client";

import { LoaderCircle, MailCheck } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";

interface ForgotPasswordFormProps {
  emailDeliveryAvailable: boolean;
  preview?: boolean;
}

export function ForgotPasswordForm({ emailDeliveryAvailable, preview = false }: ForgotPasswordFormProps) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"form" | "sent">("form");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  async function send(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setError("");
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError("Enter a valid email address.");
      requestAnimationFrame(() => document.getElementById("forgot-email")?.focus());
      return;
    }
    if (preview) {
      setError("Preview only: a reset email is not sent.");
      return;
    }
    setBusy(true);
    try {
      const result = await authClient.requestPasswordReset({ email: normalizedEmail, redirectTo: "/reset-password" });
      if (result.error) {
        setError(result.error.status === 429 ? "Too many requests. Wait a moment and try again." : "We couldn’t send reset instructions. Try again.");
        requestAnimationFrame(() => errorRef.current?.focus());
        return;
      }
      setState("sent");
    } catch {
      setError("We couldn’t send reset instructions. Check your connection and try again.");
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  if (state === "sent") {
    return (
      <section className="auth-form auth-centered-state" aria-live="polite">
        <div className="auth-state-icon"><MailCheck size={20} aria-hidden="true" /></div>
        <header className="auth-form-heading">
          <h1 className="auth-heading">Check your email</h1>
          <p className="auth-subtitle">If an account exists for this address, a password reset link is on its way.</p>
        </header>
        <p className="auth-form-note auth-email-recipient">{email.trim().toLowerCase()}</p>
        <button type="button" className="auth-secondary-button" disabled={busy || !emailDeliveryAvailable} onClick={() => void send()}>
          {busy ? <LoaderCircle className="auth-spinner" size={15} aria-hidden="true" /> : null}
          {busy ? "Sending…" : "Resend email"}
        </button>
        {error ? <div ref={errorRef} tabIndex={-1} role="alert" className="auth-error-banner">{error}</div> : null}
        <a className="auth-link auth-back-link" href="/sign-in">← Back to sign in</a>
      </section>
    );
  }

  return (
    <div className="auth-form auth-reset-request-form">
      <header className="auth-form-heading">
        <h1 className="auth-heading">Forgot your password?</h1>
        <p className="auth-subtitle">No worries. Enter the email address associated with your account and we’ll send you a link to reset your password.</p>
      </header>
      {!emailDeliveryAvailable ? <p className="auth-form-note" role="status">Email delivery is not configured for this deployment. Password recovery is unavailable right now.</p> : null}
      <form onSubmit={send} noValidate className="auth-form-fields">
        <div className="auth-field">
          <label className="auth-label" htmlFor="forgot-email">Email address</label>
          <input id="forgot-email" name="email" type="email" inputMode="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required className="auth-input" placeholder="Enter your registered email" />
        </div>
        <div ref={errorRef} tabIndex={error ? -1 : undefined} className={`auth-forgot-status ${error ? "has-error" : ""}`} role={error ? "alert" : "status"} aria-live="polite">{error}</div>
        <button type="submit" className="auth-submit-button" disabled={busy || !emailDeliveryAvailable}>
          {busy ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : null}
          {busy ? "Sending reset link…" : "Send reset link"}
        </button>
      </form>
      <p className="auth-switch-copy">Remember your password? <a className="auth-link" href="/sign-in">Sign in</a></p>
    </div>
  );
}
