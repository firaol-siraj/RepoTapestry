import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { authFontClassName } from "@/app/auth-fonts";
import { AuthWelcomeContent } from "@/components/auth/auth-welcome-content";
import { getSafeNextPath } from "@/lib/auth-redirect";
import { getCurrentSession } from "@/lib/auth-session";

export const metadata: Metadata = {
  title: "You're all set · RepoTapestry",
  description: "Your RepoTapestry account is verified and ready to use.",
  robots: { index: false, follow: false },
};

export const instant = false;

interface WelcomePageProps {
  searchParams: Promise<{ next?: string }>;
}

export default async function AuthWelcomePage({ searchParams }: WelcomePageProps) {
  const params = await searchParams;
  const nextPath = getSafeNextPath(params.next);
  const session = await getCurrentSession();
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(nextPath)}`);
  return <div className={authFontClassName}><AuthWelcomeContent nextPath={nextPath} /></div>;
}
