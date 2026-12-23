"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { signOut } from "@/lib/auth-client";

export function SignOutButton() {
  const router = useRouter();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function handleSignOut() {
    if (inFlight.current) return;
    inFlight.current = true;
    setIsPending(true);
    setError(null);
    try {
      await signOut();
      router.push("/sign-in");
      router.refresh();
    } catch {
      setError("Sign out could not be confirmed. Please try again.");
    } finally {
      inFlight.current = false;
      setIsPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={() => void handleSignOut()}
        disabled={isPending}
        className="rounded-lg border border-[#34445A] bg-[#111F33] px-4 py-2.5 text-sm font-medium text-[#D7E2F3] transition hover:border-[#5A718F] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? "Signing out..." : "Sign out"}
      </button>
      {error ? <p role="alert" className="max-w-64 text-right text-xs text-red-300">{error}</p> : null}
    </div>
  );
}
