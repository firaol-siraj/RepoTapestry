import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "RepoTapestry — Understand any codebase before you change anything",
  description:
    "AI-powered codebase intelligence, interactive architecture maps, and evidence-backed investigations.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
