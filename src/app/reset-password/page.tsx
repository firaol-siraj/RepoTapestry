import type { Metadata } from "next";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";

export const metadata: Metadata = {
  title: "Create a new password · RepoTapestry",
  description: "Set a new password for your RepoTapestry account.",
  robots: { index: false, follow: false },
};

export const instant = false;

interface ResetPasswordPageProps {
  searchParams: Promise<{ token?: string; error?: string; state?: string }>;
}

export default async function ResetPasswordPage({ searchParams }: ResetPasswordPageProps) {
  const params = await searchParams;
  const token = typeof params.token === "string" && params.token.length <= 256 ? params.token : "";
  const initialState = params.error || params.state === "expired" || params.state === "invalid" ? "invalid" : "form";
  return (
    <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-reset-password" footer={<AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} />}>
      <ResetPasswordForm token={token} initialState={initialState} />
    </AuthShell>
  );
}
