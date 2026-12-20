import { notFound } from "next/navigation";
import { connection } from "next/server";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsSecurityPage } from "@/components/settings/settings-security-page";
import { createSecuritySettingsFixture } from "@/lib/settings/security-fixture";

const overpass = localFont({ src: "../../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

interface PreviewProps { searchParams: Promise<{ noWorkspace?: string }> }

export default function SecuritySettingsPreviewPage({ searchParams }: PreviewProps) {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Security preview…</main>}><SecuritySettingsPreviewContent searchParams={searchParams} /></Suspense></div>;
}

async function SecuritySettingsPreviewContent({ searchParams }: PreviewProps) {
  await connection();
  const params = await searchParams;
  const fixture = createSecuritySettingsFixture();
  const data = params.noWorkspace === "1" ? { ...fixture, workspaces: [] } : fixture;
  return <SettingsSecurityPage data={data} mode="preview" previewHref="/dashboard/settings/preview/security" />;
}
