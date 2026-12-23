import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsIndexingPage } from "@/components/settings/settings-indexing-page";
import { INDEXING_SETTINGS_FIXTURE } from "@/lib/settings/indexing-fixture";
import { can, type SettingsRole } from "@/lib/settings/permissions";

const overpass = localFont({ src: "../../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

interface PreviewProps { searchParams: Promise<{ role?: string }> }

export default function IndexingSettingsPreviewPage({ searchParams }: PreviewProps) {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Indexing preview…</main>}><IndexingPreviewContent searchParams={searchParams} /></Suspense></div>;
}

async function IndexingPreviewContent({ searchParams }: PreviewProps) {
  const params = await searchParams;
  const requestedRole = params.role?.toUpperCase();
  const role: SettingsRole = requestedRole === "ADMIN" || requestedRole === "MEMBER" ? requestedRole : "OWNER";
  const data = { ...INDEXING_SETTINGS_FIXTURE, workspace: { ...INDEXING_SETTINGS_FIXTURE.workspace, role }, permissions: { canEdit: can(role, "EDIT_SETTINGS"), canReindex: can(role, "INDEX_REPOSITORIES") } };
  return <SettingsIndexingPage data={data} workspaces={[{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role }]} />;
}
