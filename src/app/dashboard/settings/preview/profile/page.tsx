import { notFound } from "next/navigation";
import { connection } from "next/server";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsProfilePage } from "@/components/settings/settings-profile-page";
import { createProfilePreferencesFixture } from "@/lib/settings/profile-fixture";

const overpass = localFont({ src: "../../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

interface PreviewProps { searchParams: Promise<{ noWorkspace?: string }> }

export default function ProfilePreferencesPreviewPage({ searchParams }: PreviewProps) {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Profile &amp; Preferences preview…</main>}><ProfilePreferencesPreviewContent searchParams={searchParams} /></Suspense></div>;
}

async function ProfilePreferencesPreviewContent({ searchParams }: PreviewProps) {
  const params = await searchParams;
  await connection();
  const fixture = createProfilePreferencesFixture();
  const withoutWorkspace = params.noWorkspace === "1";
  const data = withoutWorkspace ? { ...fixture, workspaces: [] } : fixture;
  return <SettingsProfilePage data={data} mode="preview" previewHref="/dashboard/settings/preview/profile" repositories={[
    { id: "fixture-repo-checkout", fullName: "acme/checkout-platform" },
    { id: "fixture-repo-billing", fullName: "acme/billing-core" },
  ]} />;
}
