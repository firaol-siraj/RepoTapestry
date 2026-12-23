import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthLegalLinks, AuthShell } from "@/components/auth/auth-shell";
import { SignInForm } from "@/components/auth/sign-in-form";
import { authFontClassName, configuredLegalUrl } from "@/app/auth-fonts";
import { getSafeNextPath } from "@/lib/auth-redirect";
import { getCurrentSession } from "@/lib/auth-session";
import { getWorkspaceInvitationEmailByToken } from "@/lib/services/workspace-members-service";
import { authEmailDeliveryAvailable } from "@/lib/services/invitation-email-service";

export const metadata: Metadata = {
  title: "Sign in · RepoTapestry",
  description: "Sign in to RepoTapestry and understand how your codebase fits together.",
  robots: { index: false, follow: false },
};

// Auth pages need the request cookies and query parameters before rendering.
// They may block on those user-specific values instead of being instant routes.
export const instant = false;

interface SignInPageProps {
  searchParams: Promise<{ next?: string; callbackUrl?: string; authError?: string; error?: string }>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const nextPath = getSafeNextPath(params.next ?? params.callbackUrl);
  const session = await getCurrentSession();
  if (session) redirect(nextPath);
  const inviteMatch = /^\/invite\/([A-Za-z0-9_-]{32,128})$/.exec(nextPath);
  const invitationEmail = inviteMatch ? await getWorkspaceInvitationEmailByToken(inviteMatch[1]) ?? undefined : undefined;
  const githubEnabled = Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
  const termsUrl = configuredLegalUrl(process.env.TERMS_URL);
  const privacyUrl = configuredLegalUrl(process.env.PRIVACY_URL);
  const emailDeliveryAvailable = authEmailDeliveryAvailable();

  return (
    <AuthShell fontClassName={authFontClassName} footer={<AuthLegalLinks termsUrl={termsUrl} privacyUrl={privacyUrl} />}>
      <SignInForm nextPath={nextPath} invitationEmail={invitationEmail} githubEnabled={githubEnabled} emailDeliveryAvailable={emailDeliveryAvailable} providerError={params.error ?? params.authError} />
    </AuthShell>
  );
}
