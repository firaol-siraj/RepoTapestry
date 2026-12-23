"use client";

import { createAuthClient } from "better-auth/react";
import { emailOTPClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({ plugins: [emailOTPClient()] });

export const {
  signUp,
  signIn,
  useSession,
  linkSocial,
  unlinkAccount,
} = authClient;

/** Calls the Better Auth sign-out endpoint through the server-side deletion check. */
export async function signOut(): Promise<void> {
  const response = await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "same-origin",
  });
  const result = await response.json().catch(() => null) as { success?: unknown } | null;
  if (!response.ok || result?.success !== true) {
    throw new Error("Sign out could not be confirmed. Please try again.");
  }
}
