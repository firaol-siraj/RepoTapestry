import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { Suspense } from "react";
import { SettingsAIDataPage } from "@/components/settings/settings-ai-data-page";
import { SETTINGS_GENERAL_FIXTURE } from "@/lib/settings/general-fixture";
import { AI_DATA_FIXTURE } from "@/lib/settings/ai-data-fixture";
import { can, type SettingsRole } from "@/lib/settings/permissions";

const overpass = localFont({ src: "../../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

interface PreviewProps {
  searchParams: Promise<{ role?: string }>;
}

export default function AIDataSettingsPreviewPage({ searchParams }: PreviewProps) {
  if (process.env.NODE_ENV === "production") notFound();
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}>
    <Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading AI &amp; Data preview…</main>}>
      <AIDataSettingsPreviewContent searchParams={searchParams} />
    </Suspense>
  </div>;
}

async function AIDataSettingsPreviewContent({ searchParams }: PreviewProps) {
  const params = await searchParams;
  const requestedRole = params.role?.toUpperCase();
  const role: SettingsRole = requestedRole === "ADMIN" || requestedRole === "MEMBER" ? requestedRole : "OWNER";
  const data = {
    ...AI_DATA_FIXTURE,
    workspace: { ...AI_DATA_FIXTURE.workspace, role },
    excludedRepositories: role === "MEMBER"
      ? { totalCount: 1, visibleNames: [], hiddenCount: 1 }
      : AI_DATA_FIXTURE.excludedRepositories,
    permissions: {
      canEdit: can(role, "EDIT_SETTINGS"),
      canDelete: can(role, "DELETE_SAVED_INVESTIGATIONS"),
    },
  };
  return <SettingsAIDataPage
    data={data}
    repositories={SETTINGS_GENERAL_FIXTURE.repositories}
    workspaces={[{ id: data.workspace.id, name: data.workspace.name, slug: data.workspace.slug, role: data.workspace.role }]}
  />;
}
