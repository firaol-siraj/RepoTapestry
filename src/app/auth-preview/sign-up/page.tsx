import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { authFontClassName } from "@/app/auth-fonts";

export const metadata = { title: "Create account preview · RepoTapestry", robots: { index: false, follow: false } };

export default function SignUpPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AuthShell fontClassName={authFontClassName} layoutClassName="auth-layout-sign-up"><SignUpForm nextPath="/dashboard" githubEnabled preview /></AuthShell>;
}
