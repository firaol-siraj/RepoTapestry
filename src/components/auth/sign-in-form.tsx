"use client";

import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { signIn } from "@/lib/auth-client";
import { authProviderErrorMessage } from "@/lib/auth/provider-error";
import { PENDING_AUTH_EMAIL_KEY } from "@/lib/auth/pending-email";
import { GitHubMark } from "@/components/auth/github-mark";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface SignInFormProps {
  nextPath?: string;
  invitationEmail?: string;
  githubEnabled?: boolean;
  emailDeliveryAvailable?: boolean;
  providerError?: string;
  preview?: boolean;
}

function completionUrl(nextPath: string) {
  return `/auth/complete?next=${encodeURIComponent(nextPath)}`;
}

export function SignInForm({ nextPath = "/dashboard", invitationEmail, githubEnabled = false, emailDeliveryAvailable = true, providerError, preview = false }: SignInFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState(invitationEmail ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(authProviderErrorMessage(providerError));
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"email" | "github" | null>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const normalizedEmail = email.trim().toLowerCase();
  const emailInvalid = Boolean(fieldError && !EMAIL_PATTERN.test(normalizedEmail));
  const passwordInvalid = Boolean(fieldError && EMAIL_PATTERN.test(normalizedEmail) && !password);

  useEffect(() => {
    if (providerError) bannerRef.current?.focus();
  }, [providerError]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldError(null);
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setFieldError("Enter a valid email address.");
      emailRef.current?.focus();
      return;
    }
    if (!password) {
      setFieldError("Enter your password.");
      document.getElementById("auth-password")?.focus();
      return;
    }
    if (preview) {
      setError("Preview only: sign-in details are not submitted.");
      return;
    }
    setBusy("email");
    try {
      const result = await signIn.email({ email: normalizedEmail, password });
      if (result.error) {
        const code = String(result.error.code ?? "").toUpperCase();
        if (code === "EMAIL_NOT_VERIFIED" || result.error.message?.toLowerCase().includes("email is not verified")) {
          if (emailDeliveryAvailable) {
            window.sessionStorage.setItem(PENDING_AUTH_EMAIL_KEY, normalizedEmail);
            router.push(`/verify-email?next=${encodeURIComponent(nextPath)}`);
            return;
          }
          setError("This email needs verification, but email delivery is not configured for this deployment.");
        } else {
          setError(result.error.status === 429
            ? "Too many attempts. Try again in a few minutes."
            : "Incorrect email or password.");
        }
        return;
      }
      router.push(completionUrl(nextPath));
      router.refresh();
    } catch {
      setError("We couldn’t sign you in. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function startGitHub() {
    setError(null);
    if (preview) {
      setError("Preview only: GitHub sign-in is not started.");
      return;
    }
    setBusy("github");
    try {
      const errorParams = new URLSearchParams({ authError: "github" });
      if (nextPath) errorParams.set("next", nextPath);
      const result = await signIn.social({
        provider: "github",
        callbackURL: completionUrl(nextPath),
        errorCallbackURL: `/sign-in?${errorParams.toString()}`,
      });
      if (result.error) {
        const code = String(result.error.code ?? result.error.message ?? "provider").toLowerCase();
        setError(authProviderErrorMessage(code) ?? "GitHub sign-in could not be completed. Try again or use email and password.");
        setBusy(null);
      }
    } catch {
      setError("GitHub sign-in could not be started. Try again or use email and password.");
      setBusy(null);
    }
  }

  return (
    <div className="auth-form auth-signin-form">
      <header className="auth-form-heading">
        <h1 className="auth-heading">Sign in to RepoTapestry</h1>
        <p className="auth-subtitle">Understand how your codebase fits together.</p>
      </header>

      {error ? <div ref={bannerRef} tabIndex={-1} role="alert" aria-live="polite" className="auth-error-banner">{error}</div> : null}

      <button type="button" className="auth-social-button" onClick={startGitHub} disabled={busy !== null || !githubEnabled} title={!githubEnabled ? "GitHub sign-in is not configured" : undefined}>
        {busy === "github" ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : <GitHubMark />}
        <span>{busy === "github" ? "Connecting to GitHub…" : "Continue with GitHub"}</span>
      </button>
      {!githubEnabled && !preview ? <p className="auth-field-error">GitHub sign-in is not configured for this deployment.</p> : null}

      <div className="auth-divider" aria-hidden="true">or</div>

      <form onSubmit={submit} noValidate className="auth-form-fields">
        <div className="auth-field">
          <label className="auth-label" htmlFor="auth-email">Email address</label>
          <input ref={emailRef} id="auth-email" name="email" type="email" inputMode="email" autoComplete="email" required readOnly={Boolean(invitationEmail)} value={email} onChange={(event) => { setEmail(event.target.value); setFieldError(null); }} aria-invalid={emailInvalid} aria-describedby={emailInvalid ? "auth-email-error" : undefined} className="auth-input" placeholder="Enter your email address" />
          {emailInvalid ? <p id="auth-email-error" className="auth-field-error">{fieldError}</p> : null}
        </div>
        <div className="auth-field">
          <div className="auth-label-row"><label className="auth-label" htmlFor="auth-password">Password</label><a className="auth-link" href="/forgot-password">Forgot password?</a></div>
          <div className="auth-input-wrap">
            <input id="auth-password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(event) => { setPassword(event.target.value); setFieldError(null); }} aria-invalid={passwordInvalid} aria-describedby={passwordInvalid ? "auth-password-error" : undefined} className="auth-input" placeholder="Enter your password" />
            <button type="button" className="auth-eye" aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}><span aria-hidden="true">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</span></button>
          </div>
          {passwordInvalid ? <p id="auth-password-error" className="auth-field-error">{fieldError}</p> : null}
        </div>
        <button type="submit" className="auth-submit-button" disabled={busy !== null}>
          {busy === "email" ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : null}
          {busy === "email" ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <p className="auth-switch-copy">New to RepoTapestry? <a className="auth-link" href={`/sign-up${nextPath !== "/dashboard" ? `?next=${encodeURIComponent(nextPath)}` : ""}`}>Create an account</a></p>
    </div>
  );
}
