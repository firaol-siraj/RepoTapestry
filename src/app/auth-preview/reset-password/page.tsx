import { notFound } from "next/navigation";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";

export const metadata = { title: "Reset password preview · RepoTapestry", robots: { index: false, follow: false } };

export default function ResetPasswordPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-reset-password" footer={<AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} />}><ResetPasswordForm token="preview-token" preview /></AuthShell>;
}
