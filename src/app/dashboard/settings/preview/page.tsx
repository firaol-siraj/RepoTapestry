import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { SettingsGeneralPage } from "@/components/settings/settings-general-page";
import { SETTINGS_GENERAL_FIXTURE } from "@/lib/settings/general-fixture";

const overpass = localFont({
  src: "../../../fonts/Overpass-latin.woff2",
  weight: "400 700",
  variable: "--font-overpass",
  display: "swap",
});
const commissioner = localFont({
  src: "../../../fonts/Commissioner-latin.woff2",
  weight: "400 700",
  variable: "--font-commissioner",
  display: "swap",
});
const redHatMono = localFont({
  src: "../../../fonts/RedHatMono-latin.woff2",
  weight: "400 700",
  variable: "--font-red-hat-mono",
  display: "swap",
});

export default function SettingsGeneralPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}>
      <SettingsGeneralPage data={SETTINGS_GENERAL_FIXTURE} />
    </div>
  );
}
