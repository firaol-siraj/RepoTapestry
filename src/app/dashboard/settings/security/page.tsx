import type { Metadata } from "next";
import localFont from "next/font/local";
import { connection } from "next/server";
import { Suspense } from "react";
import { SettingsSecurityPage } from "@/components/settings/settings-security-page";
import { requireAuth } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { listOwnAuthEvents, listOwnSecuritySessions } from "@/lib/services/account-security-service";
import { listWorkspacesForUser } from "@/lib/services/workspace-service";

const overpass = localFont({ src: "../../../fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "../../../fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "../../../fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export const metadata: Metadata = { title: "Security | RepoTapestry", description: "Manage sign-in methods and active sessions for your account." };

export default function SecuritySettingsPage() {
  return <div className={`${overpass.variable} ${commissioner.variable} ${redHatMono.variable}`}><Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-settings-canvas text-sm text-settings-muted">Loading Security…</main>}><SecuritySettingsContent /></Suspense></div>;
}

async function SecuritySettingsContent() {
  await connection();
  const session = await requireAuth("/sign-in");
  const [workspaces, accounts, sessions, events] = await Promise.all([
    listWorkspacesForUser(session.user.id),
    prisma.account.findMany({ where: { userId: session.user.id }, select: { providerId: true } }),
    listOwnSecuritySessions(session.user.id, session.session.id),
    listOwnAuthEvents(session.user.id),
  ]);
  return <SettingsSecurityPage data={{
    name: session.user.name?.trim() || session.user.email.split("@")[0] || "Developer",
    email: session.user.email,
    githubConnected: accounts.some((account) => account.providerId === "github"),
    passwordEnabled: accounts.some((account) => account.providerId === "credential"),
    workspaces: workspaces.map(({ id, name, slug, role }) => ({ id, name, slug, role })),
    sessions: sessions.map((item) => ({ ...item, createdAt: item.createdAt.toISOString(), lastActiveAt: item.lastActiveAt.toISOString(), expiresAt: item.expiresAt.toISOString() })),
    events: events.map((item) => ({ ...item, createdAt: item.createdAt.toISOString() })),
  }} mode="live" previewHref="/dashboard/settings/security" />;
}
