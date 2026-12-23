import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth/auth-shell";
import { authFontClassName } from "@/app/auth-fonts";
import { InvitationAccept } from "@/components/auth/invitation-accept";
import { getCurrentSession } from "@/lib/auth-session";

export const metadata: Metadata = {
  title: "Accept Invitation | RepoTapestry",
  robots: { index: false, follow: false },
};

export default function AcceptInvitationPage({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<AuthShell fontClassName={authFontClassName} title="Checking invitation" subtitle="Loading invitation details…" footer={<span>Keep this invitation link private.</span>}><div className="text-sm text-zinc-600">Checking the invitation token…</div></AuthShell>}>
      <AcceptInvitationContent params={params} />
    </Suspense>
  );
}

async function AcceptInvitationContent({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const [{ token }, session] = await Promise.all([params, getCurrentSession()]);
  const nextPath = `/invite/${encodeURIComponent(token)}`;
  if (!session) {
    return <AuthShell fontClassName={authFontClassName} title="You’re invited" subtitle="Sign in or create an account to accept this workspace invitation." footer={<span>Invitations can only be accepted by the account with the invited email address.</span>}>
      <div className="space-y-3">
        <Link href={`/sign-in?next=${encodeURIComponent(nextPath)}`} className="flex w-full items-center justify-center rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-zinc-800">Sign in to accept</Link>
        <Link href={`/sign-up?next=${encodeURIComponent(nextPath)}`} className="flex w-full items-center justify-center rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-50">Create account</Link>
      </div>
    </AuthShell>;
  }
  if (!session.user.emailVerified) {
    redirect(`/verify-email?next=${encodeURIComponent(nextPath)}`);
  }
  return <AuthShell fontClassName={authFontClassName} title="Accept workspace invitation" subtitle="Join the workspace associated with this invitation." footer={<Link href="/dashboard" className="font-medium text-zinc-900 underline-offset-4 hover:underline">Return to RepoTapestry</Link>}><InvitationAccept token={token} /></AuthShell>;
}
