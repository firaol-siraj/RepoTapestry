"use client";

import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { signIn, signUp } from "@/lib/auth-client";
import { getPasswordChecks, validatePassword } from "@/lib/auth/password-policy";
import { PENDING_AUTH_EMAIL_KEY } from "@/lib/auth/pending-email";
import { authProviderErrorMessage } from "@/lib/auth/provider-error";
import { GitHubMark } from "@/components/auth/github-mark";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
type FieldName = "name" | "email" | "password" | "confirmPassword";
type FieldErrors = Partial<Record<FieldName, string>>;

interface SignUpFormProps {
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

export function SignUpForm({ nextPath = "/dashboard", invitationEmail, githubEnabled = false, emailDeliveryAvailable = true, providerError, preview = false }: SignUpFormProps) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(invitationEmail ?? "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(authProviderErrorMessage(providerError));
  const [busy, setBusy] = useState<"email" | "github" | null>(null);
  const [announcedRequirements, setAnnouncedRequirements] = useState("");
  const firstInvalidRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const checks = getPasswordChecks(password);
  const visibleStrength = [checks.length, checks.uppercase, checks.number].filter(Boolean).length;

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setAnnouncedRequirements(`Password requirements: ${checks.length ? "8 or more characters met" : "8 or more characters not met"}; ${checks.uppercase ? "uppercase letter met" : "uppercase letter not met"}; ${checks.number ? "number met" : "number not met"}.`);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [checks.length, checks.uppercase, checks.number]);

  useEffect(() => {
    if (providerError) bannerRef.current?.focus();
  }, [providerError]);

  function showFieldErrors(next: FieldErrors) {
    setErrors(next);
    const first = (Object.keys(next) as FieldName[])[0];
    const ids: Record<FieldName, string> = {
      name: "auth-name", email: "auth-email", password: "auth-password", confirmPassword: "auth-confirm-password",
    };
    if (first) requestAnimationFrame(() => document.getElementById(ids[first])?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setErrors({});
    const trimmedName = name.trim();
    const normalizedEmail = email.trim().toLowerCase();
    const nextErrors: FieldErrors = {};
    if (!trimmedName || trimmedName.length > 80) nextErrors.name = "Enter a name between 1 and 80 characters.";
    if (!EMAIL_PATTERN.test(normalizedEmail)) nextErrors.email = "Enter a valid email address.";
    const passwordError = validatePassword(password);
    if (passwordError) nextErrors.password = passwordError;
    if (password !== confirmPassword) nextErrors.confirmPassword = "Passwords do not match.";
    if (Object.keys(nextErrors).length) {
      showFieldErrors(nextErrors);
      return;
    }
    if (preview) {
      setError("Preview only: account details are not submitted.");
      return;
    }

    setBusy("email");
    try {
      const result = await signUp.email({ name: trimmedName, email: normalizedEmail, password });
      if (result.error) {
        if (result.error.status === 422 || String(result.error.code ?? "").includes("USER_ALREADY_EXISTS")) {
          setError("An account with this email already exists. Sign in instead.");
        } else if (result.error.status === 429) {
          setError("Too many attempts. Try again in a few minutes.");
        } else {
          setError("We couldn’t create your account. Check your details and try again.");
        }
        requestAnimationFrame(() => bannerRef.current?.focus());
        return;
      }
      if (typeof window !== "undefined") window.sessionStorage.setItem(PENDING_AUTH_EMAIL_KEY, normalizedEmail);
      router.push(`/verify-email?next=${encodeURIComponent(nextPath)}`);
      router.refresh();
    } catch {
      setError("We couldn’t create your account. Check your connection and try again.");
      requestAnimationFrame(() => bannerRef.current?.focus());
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
        errorCallbackURL: `/sign-up?${errorParams.toString()}`,
      });
      if (result.error) {
        setError(authProviderErrorMessage(String(result.error.code ?? result.error.message ?? "provider")));
        setBusy(null);
      }
    } catch {
      setError("GitHub sign-in could not be started. Try again or use email and password.");
      setBusy(null);
    }
  }

  const emailHref = `/sign-in${nextPath !== "/dashboard" ? `?next=${encodeURIComponent(nextPath)}` : ""}`;
  return (
    <div className="auth-form auth-signup-form">
      <header className="auth-form-heading">
        <h1 className="auth-heading">Create your RepoTapestry account</h1>
        <p className="auth-subtitle">Start understanding your codebase with a clearer view of its architecture and dependencies.</p>
      </header>

      {error ? <div ref={bannerRef} tabIndex={-1} role="alert" aria-live="polite" className="auth-error-banner">{error}</div> : null}
      {!emailDeliveryAvailable ? <p role="status" className="auth-form-note">Email delivery is not configured for this deployment. Email sign-up is unavailable right now.</p> : null}
      <form onSubmit={submit} noValidate className="auth-form-fields">
        <div className="auth-field">
          <label className="auth-label" htmlFor="auth-name">Full name</label>
          <input ref={firstInvalidRef} id="auth-name" name="name" type="text" autoComplete="name" required maxLength={80} value={name} onChange={(event) => { setName(event.target.value); setErrors((current) => ({ ...current, name: undefined })); }} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? "auth-name-error" : undefined} className="auth-input" placeholder="Enter your full name" />
          {errors.name ? <p id="auth-name-error" className="auth-field-error">{errors.name}</p> : null}
        </div>
        <div className="auth-field">
          <label className="auth-label" htmlFor="auth-email">Work email</label>
          <input id="auth-email" name="email" type="email" inputMode="email" autoComplete="email" required readOnly={Boolean(invitationEmail)} value={email} onChange={(event) => { setEmail(event.target.value); setErrors((current) => ({ ...current, email: undefined })); }} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? "auth-email-error" : undefined} className="auth-input" placeholder="you@company.com" />
          {errors.email ? <p id="auth-email-error" className="auth-field-error">{errors.email}</p> : null}
        </div>
        <div className="auth-field">
          <label className="auth-label" htmlFor="auth-password">Password</label>
          <div className="auth-input-wrap">
            <input id="auth-password" name="password" type={showPassword ? "text" : "password"} autoComplete="new-password" required minLength={8} maxLength={128} value={password} onChange={(event) => { setPassword(event.target.value); setErrors((current) => ({ ...current, password: undefined })); }} aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? "auth-password-error" : "auth-password-help"} className="auth-input" placeholder="Create a password" />
            <button type="button" className="auth-eye" aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}><span aria-hidden="true">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</span></button>
          </div>
          <div className="auth-strength" aria-hidden="true">{[0, 1, 2].map((index) => <span key={index} className={`auth-strength-segment ${index < visibleStrength ? "is-valid" : ""}`} />)}<span className="auth-strength-label">Strength</span></div>
          <div className="auth-requirements" id="auth-password-help">
            <span className={`auth-requirement ${checks.length ? "is-valid" : ""}`}><i />8+ characters</span>
            <span className={`auth-requirement ${checks.uppercase ? "is-valid" : ""}`}><i />1 uppercase</span>
            <span className={`auth-requirement ${checks.number ? "is-valid" : ""}`}><i />1 number</span>
          </div>
          <span className="auth-visually-hidden" aria-live="polite">{announcedRequirements}</span>
          {errors.password ? <p id="auth-password-error" className="auth-field-error">{errors.password}</p> : null}
        </div>
        <div className="auth-field">
          <label className="auth-label" htmlFor="auth-confirm-password">Confirm password</label>
          <div className="auth-input-wrap">
            <input id="auth-confirm-password" name="confirmPassword" type={showConfirmPassword ? "text" : "password"} autoComplete="new-password" required minLength={8} maxLength={128} value={confirmPassword} onChange={(event) => { setConfirmPassword(event.target.value); setErrors((current) => ({ ...current, confirmPassword: undefined })); }} aria-invalid={Boolean(errors.confirmPassword)} aria-describedby={errors.confirmPassword ? "auth-confirm-error" : undefined} className="auth-input" placeholder="Confirm your password" />
            <button type="button" className="auth-eye" aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"} aria-pressed={showConfirmPassword} onClick={() => setShowConfirmPassword((value) => !value)}><span aria-hidden="true">{showConfirmPassword ? <EyeOff size={17} /> : <Eye size={17} />}</span></button>
          </div>
          {errors.confirmPassword ? <p id="auth-confirm-error" className="auth-field-error">{errors.confirmPassword}</p> : null}
        </div>
        <button type="submit" className="auth-submit-button" disabled={busy !== null || !emailDeliveryAvailable}>
          {busy === "email" ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : null}
          {busy === "email" ? "Creating account…" : "Create account"}
        </button>
      </form>

      <div className="auth-divider" aria-hidden="true">or</div>
      <button type="button" className="auth-social-button" onClick={startGitHub} disabled={busy !== null || !githubEnabled} title={!githubEnabled ? "GitHub sign-in is not configured" : undefined}>
        {busy === "github" ? <LoaderCircle className="auth-spinner" size={16} aria-hidden="true" /> : <GitHubMark />}
        <span>{busy === "github" ? "Connecting to GitHub…" : "Continue with GitHub"}</span>
      </button>
      {!githubEnabled && !preview ? <p className="auth-field-error">GitHub sign-in is not configured for this deployment.</p> : null}
      <p className="auth-switch-copy">Already have an account? <a className="auth-link" href={emailHref}>Sign in</a></p>
    </div>
  );
}
