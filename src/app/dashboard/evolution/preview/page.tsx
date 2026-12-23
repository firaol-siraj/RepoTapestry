import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { EvolutionStitchView } from "@/components/evolution/evolution-stitch-view";
import { EVOLUTION_STITCH_FIXTURE } from "@/lib/evolution/fixture";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export default function EvolutionStitchPreviewPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <EvolutionStitchView
    data={EVOLUTION_STITCH_FIXTURE}
    user={{ name: "Maya Lin", email: "maya.lin@example.com" }}
    fontClassName={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}
  />;
}
