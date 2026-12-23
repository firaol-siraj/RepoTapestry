import { notFound } from "next/navigation";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { VerifyEmailForm } from "@/components/auth/verify-email-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";

export const metadata = { title: "Verify email preview · RepoTapestry", robots: { index: false, follow: false } };

export default function VerifyEmailPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-verify-email" footer={<AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} />}><VerifyEmailForm nextPath="/dashboard" initialEmail="firaol@example.com" emailDeliveryAvailable preview /></AuthShell>;
}
