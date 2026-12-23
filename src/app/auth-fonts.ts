import localFont from "next/font/local";

export const authOverpass = localFont({ src: "./fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
export const authCommissioner = localFont({ src: "./fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
export const authRedHatMono = localFont({ src: "./fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const authFontClassName = `${authOverpass.variable} ${authCommissioner.variable} ${authRedHatMono.variable}`;

export function configuredLegalUrl(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}
