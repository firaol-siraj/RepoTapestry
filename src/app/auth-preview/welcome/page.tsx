import { notFound } from "next/navigation";
import { AuthWelcomeContent } from "@/components/auth/auth-welcome-content";
import { authFontClassName } from "@/app/auth-fonts";

export const metadata = { title: "Welcome preview · RepoTapestry", robots: { index: false, follow: false } };

export default function AuthWelcomePreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={authFontClassName}><AuthWelcomeContent /></div>;
}
