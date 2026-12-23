import { notFound } from "next/navigation";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";

export const metadata = { title: "Forgot password preview · RepoTapestry", robots: { index: false, follow: false } };

export default function ForgotPasswordPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-forgot-password" footer={<AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} />}><ForgotPasswordForm emailDeliveryAvailable preview /></AuthShell>;
}
