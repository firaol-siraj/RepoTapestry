"use client";

import { Eye, EyeOff, LoaderCircle, ShieldCheck } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";
import { getPasswordChecks, validatePassword } from "@/lib/auth/password-policy";

type ResetState = "form" | "success" | "invalid";

interface ResetPasswordFormProps {
  token: string;
  initialState?: ResetState;
  preview?: boolean;
}

export function ResetPasswordForm({ token, initialState = "form", preview = false }: ResetPasswordFormProps) {
  const [state, setState] = useState<ResetState>(token ? initialState : "invalid");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const checks = getPasswordChecks(password);
  const strength = [checks.length, checks.uppercase, checks.number].filter(Boolean).length;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      requestAnimationFrame(() => document.getElementById("reset-password")?.focus());
      return;
    }
    if (password !== confirmation) {
      setError("Passwords do not match.");
      requestAnimationFrame(() => document.getElementById("reset-confirm-password")?.focus());
      return;
    }
    if (!token) {
      setState("invalid");
      return;
    }
    if (preview) {
      setError("Preview only: your password was not changed.");
      return;
    }

    setBusy(true);
    try {
      const result = await authClient.resetPassword({ newPassword: password, token });
      if (result.error) {
        const code = String(result.error.code ?? "").toUpperCase();
        if (code.includes("TOKEN") || result.error.status === 400) setState("invalid");
        else setError(result.error.status === 429 ? "Too many attempts. Wait a moment and try again." : "We couldn’t update your password. Try again.");
        requestAnimationFrame(() => statusRef.current?.focus());
        return;
      }
      setState("success");
    } catch {
      setError("We couldn’t update your password. Check your connection and try again.");
      requestAnimationFrame(() => statusRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  if (state === "success") {
    return (
      <section className="auth-form auth-centered-state" aria-live="polite">
        <div className="auth-state-icon"><ShieldCheck size={20} aria-hidden="true" /></div>
        <header className="auth-form-heading">
          <h1 className="auth-heading">Password updated</h1>
          <p className="auth-subtitle">Your password has been changed. Sign in with your new password to continue.</p>
        </header>
        <a className="auth-submit-button auth-button-link" href="/sign-in">Back to sign in</a>
      </section>
    );
  }

  if (state === "invalid") {
    return (
      <section ref={statusRef} tabIndex={-1} className="auth-form auth-centered-state" aria-live="polite">
        <div className="auth-state-icon"><ShieldCheck size={20} aria-hidden="true" /></div>
        <header className="auth-form-heading">
          <h1 className="auth-heading">Reset link expired</h1>
          <p className="auth-subtitle">This reset link is expired or invalid. Request a new link to choose a password.</p>
        </header>
        <a className="auth-submit-button auth-button-link" href="/forgot-password">Request a new link</a>
        <a className="auth-link auth-back-link" href="/sign-in">← Back to sign in</a>
      </section>
    );
  }

  return (
    <div className="auth-form auth-reset-form">
      <header className="auth-form-heading">
        <h1 className="auth-heading">Create a new password</h1>
        <p className="auth-subtitle">Choose a strong password to secure your RepoTapestry account.</p>
      </header>
      <form onSubmit={submit} noValidate className="auth-form-fields">
        <div className="auth-field">
          <label className="auth-label" htmlFor="reset-password">New password</label>
          <div className="auth-input-wrap">
            <input id="reset-password" name="newPassword" type={showPassword ? "text" : "password"} autoComplete="new-password" required minLength={8} maxLength={128} value={password} onChange={(event) => { setPassword(event.target.value); setError(""); }} aria-describedby="reset-password-help" className="auth-input" placeholder="Enter your new password" />
            <button type="button" className="auth-eye" aria-label={showPassword ? "Hide new password" : "Show new password"} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}><span aria-hidden="true">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</span></button>
          </div>
          <div className="auth-strength" aria-hidden="true">{[0, 1, 2].map((index) => <span key={index} className={`auth-strength-segment ${index < strength ? "is-valid" : ""}`} />)}<span className="auth-strength-label">{!password ? "Strength" : strength >= 4 ? "Strong" : strength >= 2 ? "Fair" : "Weak"}</span></div>
          <div className="auth-requirements" id="reset-password-help">
            <span className={`auth-requirement ${checks.length ? "is-valid" : ""}`}><i />8+ characters</span>
            <span className={`auth-requirement ${checks.uppercase ? "is-valid" : ""}`}><i />1 uppercase</span>
            <span className={`auth-requirement ${checks.number ? "is-valid" : ""}`}><i />1 number</span>
          </div>
        </div>
        <div className="auth-field">
          <label className="auth-label" htmlFor="reset-confirm-password">Confirm new password</label>
          <div className="auth-input-wrap">
            <input id="reset-confirm-password" name="confirmPassword" type={showConfirmation ? "text" : "password"} autoComplete="new-password" required minLength={8} maxLength={128} value={confirmation} onChange={(event) => { setConfirmation(event.target.value); setError(""); }} className="auth-input" placeholder="Re-enter your new password" />
            <button type="button" className="auth-eye" aria-label={showConfirmation ? "Hide confirm new password" : "Show confirm new password"} aria-pressed={showConfirmation} onClick={() => setShowConfirmation((value) => !value)}><span aria-hidden="true">{showConfirmation ? <EyeOff size={17} /> : <Eye size={17} />}</span></button>
          </div>
        </div>
        <div ref={statusRef} tabIndex={error ? -1 : undefined} role={error ? "alert" : "status"} aria-live="polite" className={`auth-reset-status ${error ? "has-error" : ""}`}>{error}</div>
        <button type="submit" className="auth-submit-button" disabled={busy || !token || Boolean(validatePassword(password)) || password !== confirmation}>
          {busy ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : null}
          {busy ? "Resetting password…" : "Reset password"}
        </button>
      </form>
      <p className="auth-switch-copy">Remember your password? <a className="auth-link" href="/sign-in">Back to sign in</a></p>
    </div>
  );
}
