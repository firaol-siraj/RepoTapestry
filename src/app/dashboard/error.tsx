"use client";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const migrationsPending =
    error.message.includes("Database migrations are pending") ||
    error.message.includes("does not exist in the current database") ||
    error.message.includes("P2021") ||
    error.message.includes("P2022");

  return (
    <main className="grid min-h-screen place-items-center bg-[#F7F7FA] px-5 text-[#14131F]">
      <section role="alert" className="w-full max-w-xl rounded-xl border border-[#E5E3EE] bg-white p-6">
        <h1 className="text-lg font-semibold">
          {migrationsPending ? "Database migrations are pending" : "This page could not be loaded"}
        </h1>
        <p className="mt-2 text-sm leading-6 text-[#5D5C70]">
          {migrationsPending
            ? <>Run <code className="rounded bg-[#F0EFF6] px-1.5 py-0.5 font-mono text-xs">npx prisma migrate deploy</code> and reload this page.</>
            : "An unexpected error interrupted this page. Try again, or contact your administrator if the problem continues."}
        </p>
        <button type="button" onClick={reset} className="mt-4 inline-flex min-h-9 items-center rounded-lg bg-[#2A2FC9] px-4 text-sm font-medium text-white hover:bg-[#2226CA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]">
          Try again
        </button>
      </section>
    </main>
  );
}
