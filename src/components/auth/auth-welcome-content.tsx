import { ArrowRight, CheckCircle2 } from "lucide-react";
import { configuredLegalUrl } from "@/app/auth-fonts";
import { AuthLegalLinks } from "@/components/auth/auth-shell";

export function AuthWelcomeContent({ nextPath = "/dashboard" }: { nextPath?: string }) {
  return (
    <main className="auth-welcome-page">
      <section className="auth-welcome-content" aria-labelledby="auth-welcome-title">
        <div className="auth-welcome-icon"><CheckCircle2 size={20} aria-hidden="true" /></div>
        <span className="auth-welcome-eyebrow">Welcome to RepoTapestry</span>
        <h1 id="auth-welcome-title" className="auth-heading">You’re all set!</h1>
        <p className="auth-subtitle">Your account is verified and ready. Let’s make sense of your codebase.</p>
        <div className="auth-success-graph" role="img" aria-label="Illustrative repository graph connecting a repository, API, services and data">
          <span className="auth-success-line auth-success-line-one" />
          <span className="auth-success-line auth-success-line-two" />
          <span className="auth-success-line auth-success-line-three" />
          <span className="auth-success-node auth-success-repository"><i aria-hidden="true" />Repository</span>
          <span className="auth-success-node auth-success-api"><i aria-hidden="true" />API</span>
          <span className="auth-success-node auth-success-services"><i aria-hidden="true" />Services</span>
          <span className="auth-success-node auth-success-data"><i aria-hidden="true" />Data</span>
        </div>
        <div className="auth-welcome-actions">
          <a className="auth-social-button auth-button-link" href={nextPath}>Continue to RepoTapestry <ArrowRight size={15} aria-hidden="true" /></a>
          <p className="auth-form-note">Your account is ready to use.</p>
        </div>
      </section>
      <footer className="auth-welcome-legal"><AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} /></footer>
    </main>
  );
}
