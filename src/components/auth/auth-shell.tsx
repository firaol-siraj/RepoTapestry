import type { ReactNode } from "react";
import { ArchitectureIllustration } from "@/components/auth/architecture-illustration";

interface AuthShellProps {
  children: ReactNode;
  footer?: ReactNode;
  fontClassName?: string;
  layoutClassName?: string;
  title?: string;
  subtitle?: string;
}

export function AuthShell({ children, footer, fontClassName = "", layoutClassName = "", title, subtitle }: AuthShellProps) {
  return (
    <main className={`auth-page ${layoutClassName} ${fontClassName}`}>
      <section className="auth-left" aria-label="Account access">
        <div className="auth-form-wrap">
          {title ? <header className="auth-form-heading"><h1 className="auth-heading">{title}</h1>{subtitle ? <p className="auth-subtitle">{subtitle}</p> : null}</header> : null}
          {children}
        </div>
        {footer ? <footer className="auth-legal">{footer}</footer> : null}
      </section>
      <aside className="auth-right" aria-hidden="true">
        <ArchitectureIllustration />
      </aside>
    </main>
  );
}

export function AuthLegalLinks({ termsUrl, privacyUrl }: { termsUrl?: string; privacyUrl?: string }) {
  if (!termsUrl && !privacyUrl) return null;
  return (
    <nav aria-label="Legal">
      {termsUrl ? <a href={termsUrl} target="_blank" rel="noreferrer">Terms</a> : null}
      {termsUrl && privacyUrl ? <span aria-hidden="true">·</span> : null}
      {privacyUrl ? <a href={privacyUrl} target="_blank" rel="noreferrer">Privacy</a> : null}
    </nav>
  );
}
