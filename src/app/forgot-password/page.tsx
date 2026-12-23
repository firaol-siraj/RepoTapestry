import type { Metadata } from "next";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";
import { authEmailDeliveryAvailable } from "@/lib/services/invitation-email-service";

export const metadata: Metadata = {
  title: "Forgot your password? · RepoTapestry",
  description: "Request a secure link to reset your RepoTapestry password.",
  robots: { index: false, follow: false },
};

export default function ForgotPasswordPage() {
  const emailDeliveryAvailable = authEmailDeliveryAvailable();
  return (
    <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-forgot-password" footer={<AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} />}>
      <ForgotPasswordForm emailDeliveryAvailable={emailDeliveryAvailable} />
    </AuthShell>
  );
}
