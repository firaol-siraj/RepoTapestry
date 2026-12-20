import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignInForm } from "@/components/auth/sign-in-form";
import { authFontClassName } from "@/app/auth-fonts";

export const metadata = { title: "Sign in preview · RepoTapestry", robots: { index: false, follow: false } };

export default function SignInPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AuthShell fontClassName={authFontClassName}><SignInForm nextPath="/dashboard" githubEnabled preview /></AuthShell>;
}
