import { redirect } from "next/navigation";
import { Suspense } from "react";

interface SettingsGeneralAliasProps {
  searchParams: Promise<{ workspace?: string }>;
}

export default function SettingsGeneralAlias({ searchParams }: SettingsGeneralAliasProps) {
  return (
    <Suspense fallback={null}>
      <SettingsGeneralAliasRedirect searchParams={searchParams} />
    </Suspense>
  );
}

async function SettingsGeneralAliasRedirect({ searchParams }: SettingsGeneralAliasProps) {
  const { workspace } = await searchParams;
  const suffix = workspace ? `?workspace=${encodeURIComponent(workspace)}` : "";
  redirect(`/dashboard/settings${suffix}`);
  return null;
}
