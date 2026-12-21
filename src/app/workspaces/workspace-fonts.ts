import localFont from "next/font/local";

const overpass = localFont({ src: "../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const workspaceFontClassName = `${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`;
