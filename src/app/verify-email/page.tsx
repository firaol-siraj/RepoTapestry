import type { Metadata } from "next";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { VerifyEmailForm } from "@/components/auth/verify-email-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";
import { getSafeNextPath } from "@/lib/auth-redirect";
import { authEmailDeliveryAvailable } from "@/lib/services/invitation-email-service";

export const metadata: Metadata = {
  title: "Verify your email · RepoTapestry",
  description: "Confirm the email address for your RepoTapestry account.",
  robots: { index: false, follow: false },
};

export const instant = false;

interface VerifyEmailPageProps {
  searchParams: Promise<{ next?: string }>;
}

export default async function VerifyEmailPage({ searchParams }: VerifyEmailPageProps) {
  const params = await searchParams;
  const nextPath = getSafeNextPath(params.next);
  return (
    <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-verify-email" footer={<AuthLegalLinks termsUrl={configuredLegalUrl(process.env.TERMS_URL)} privacyUrl={configuredLegalUrl(process.env.PRIVACY_URL)} />}>
      <VerifyEmailForm nextPath={nextPath} emailDeliveryAvailable={authEmailDeliveryAvailable()} />
    </AuthShell>
  );
}
