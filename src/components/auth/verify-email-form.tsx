"use client";

import { LoaderCircle, MailCheck, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { authClient } from "@/lib/auth-client";
import { PENDING_AUTH_EMAIL_KEY } from "@/lib/auth/pending-email";

interface VerifyEmailFormProps {
  nextPath: string;
  initialEmail?: string;
  emailDeliveryAvailable: boolean;
  preview?: boolean;
}

function emailErrorMessage(code: string, status?: number): string {
  const normalized = code.toUpperCase();
  if (normalized.includes("EXPIRED")) return "This code has expired. Request a new code and try again.";
  if (normalized.includes("ATTEMPTS") || status === 429) return "Too many attempts. Wait a moment before trying again.";
  return "That code doesn’t match. Check your email and try again.";
}

function subscribePendingEmail(callback: () => void) {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getPendingEmail() {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(PENDING_AUTH_EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function VerifyEmailForm({ nextPath, initialEmail, emailDeliveryAvailable, preview = false }: VerifyEmailFormProps) {
  const router = useRouter();
  const pendingEmail = useSyncExternalStore(subscribePendingEmail, getPendingEmail, () => "");
  const [editedEmail, setEditedEmail] = useState<string | null>(null);
  const email = editedEmail ?? initialEmail ?? pendingEmail;
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [busy, setBusy] = useState<"verify" | "resend" | "send" | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"error" | "info" | "success">("info");
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const normalizedEmail = email.trim().toLowerCase();
  const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function updateDigit(index: number, raw: string) {
    const clean = raw.replace(/\D/g, "");
    if (clean.length > 1) {
      const pasted = clean.slice(0, 6).split("");
      setDigits(Array.from({ length: 6 }, (_, current) => pasted[current] ?? ""));
      inputRefs.current[Math.min(pasted.length, 5)]?.focus();
      setMessage("");
      return;
    }
    setDigits((current) => current.map((value, digitIndex) => digitIndex === index ? clean : value));
    if (clean && index < 5) inputRefs.current[index + 1]?.focus();
    setMessage("");
  }

  function handleKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      setDigits((current) => current.map((value, digitIndex) => digitIndex === index - 1 ? "" : value));
      inputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      inputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < 5) {
      event.preventDefault();
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;
    event.preventDefault();
    const values = pasted.split("");
    setDigits(Array.from({ length: 6 }, (_, index) => values[index] ?? ""));
    inputRefs.current[Math.min(values.length, 5)]?.focus();
    setMessage("");
  }

  async function resend() {
    if (!hasValidEmail || !emailDeliveryAvailable || cooldown || busy) return;
    if (preview) {
      setMessage("Preview only: no verification email was sent.");
      setMessageTone("info");
      return;
    }
    setBusy("resend");
    setMessage("");
    try {
      const result = await authClient.emailOtp.sendVerificationOtp({ email: normalizedEmail, type: "email-verification" });
      if (result.error) {
        setMessage(result.error.status === 429 ? "Too many requests. Wait a moment and try again." : "We couldn’t resend the code. Try again.");
        setMessageTone("error");
      } else {
        window.sessionStorage.setItem(PENDING_AUTH_EMAIL_KEY, normalizedEmail);
        setMessage(`A new code was sent to ${normalizedEmail}.`);
        setMessageTone("info");
        setCooldown(30);
      }
    } catch {
      setMessage("We couldn’t resend the code. Check your connection and try again.");
      setMessageTone("error");
    } finally {
      setBusy(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!hasValidEmail) {
      setMessage("Enter the email address you used to create your account.");
      setMessageTone("error");
      return;
    }
    const code = digits.join("");
    if (code.length !== 6) {
      setMessage("Enter all 6 digits from your verification email.");
      setMessageTone("error");
      const firstEmpty = digits.findIndex((digit) => !digit);
      inputRefs.current[Math.max(0, firstEmpty)]?.focus();
      return;
    }
    if (preview) {
      setMessage("Preview only: the code is not checked.");
      setMessageTone("info");
      return;
    }
    setBusy("verify");
    try {
      const result = await authClient.emailOtp.verifyEmail({ email: normalizedEmail, otp: code });
      if (result.error) {
        setMessage(emailErrorMessage(String(result.error.code ?? result.error.message ?? ""), result.error.status));
        setMessageTone("error");
        setDigits(Array(6).fill(""));
        requestAnimationFrame(() => inputRefs.current[0]?.focus());
        return;
      }
      window.sessionStorage.removeItem(PENDING_AUTH_EMAIL_KEY);
      router.push(`/auth/welcome?next=${encodeURIComponent(nextPath)}`);
      router.refresh();
    } catch {
      setMessage("We couldn’t verify this code. Check your connection and try again.");
      setMessageTone("error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="auth-form auth-verify-form">
      <header className="auth-form-heading">
        <div className="auth-small-icon"><MailCheck size={18} aria-hidden="true" /></div>
        <h1 className="auth-heading">Verify your email</h1>
        <p className="auth-subtitle">One last step before you start exploring your codebase. Enter the six-digit code we sent to your email address.</p>
      </header>

      {hasValidEmail ? (
        <div className="auth-email-recipient-row"><span>{normalizedEmail}</span><a className="auth-link" href={`/sign-up?next=${encodeURIComponent(nextPath)}`}>Use a different email</a></div>
      ) : (
        <div className="auth-field">
          <label className="auth-label" htmlFor="verify-email-address">Email address</label>
          <input id="verify-email-address" type="email" inputMode="email" autoComplete="email" value={email} onChange={(event) => setEditedEmail(event.target.value)} className="auth-input" placeholder="you@example.com" />
        </div>
      )}

      {!emailDeliveryAvailable ? <p role="status" className="auth-form-note">Email delivery is not configured for this deployment. Contact your administrator to verify your email.</p> : null}
      {message ? <div role={messageTone === "error" ? "alert" : "status"} className={messageTone === "error" ? "auth-error-banner" : "auth-inline-status"}>{message}</div> : null}

      <form onSubmit={submit} noValidate className="auth-form-fields">
        <fieldset className="auth-otp-fieldset" disabled={busy === "verify"}>
          <legend className="auth-label">Verification code</legend>
          <div className="auth-otp-row">
            {digits.map((digit, index) => (
              <input
                key={index}
                ref={(element) => { inputRefs.current[index] = element; }}
                aria-label={`Verification code digit ${index + 1}`}
                aria-invalid={messageTone === "error" && Boolean(message)}
                autoComplete={index === 0 ? "one-time-code" : "off"}
                inputMode="numeric"
                maxLength={6}
                type="text"
                value={digit}
                onChange={(event) => updateDigit(index, event.target.value)}
                onKeyDown={(event) => handleKeyDown(index, event)}
                onPaste={handlePaste}
                className={`auth-otp-input ${digit ? "is-filled" : ""}`}
              />
            ))}
          </div>
        </fieldset>
        <button type="submit" className="auth-submit-button" disabled={busy !== null || !hasValidEmail}>
          {busy === "verify" ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : null}
          {busy === "verify" ? "Verifying…" : "Verify email"}
        </button>
      </form>

      <div className="auth-verify-actions">
        <span className="auth-form-note">Didn’t receive the code?</span>
        <button type="button" className="auth-link auth-text-button" disabled={!hasValidEmail || !emailDeliveryAvailable || Boolean(cooldown) || busy !== null} onClick={() => void resend()}>
          {busy === "resend" ? "Sending…" : cooldown ? `Resend in ${cooldown}s` : "Resend code"}
        </button>
      </div>
      <p className="auth-form-note auth-security-note"><ShieldCheck size={13} aria-hidden="true" /> We sent this code to confirm that you own this email address.</p>
      {busy === "verify" ? <span className="auth-visually-hidden" aria-live="polite">Checking your verification code.</span> : null}
    </div>
  );
}
