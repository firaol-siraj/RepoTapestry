"use client";

export default function RepositoriesError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f7f7fa] px-6 text-[#14131f]">
      <div role="alert" className="w-full max-w-md rounded-2xl border border-[#f3b3b3] bg-white p-6 shadow-[0_1px_2px_rgba(20,19,31,0.04)]">
        <h1 className="text-lg font-semibold">Repositories could not be loaded</h1>
        <p className="mt-2 text-sm leading-6 text-[#5d5c70]">{error.message || "Something went wrong while loading this workspace."}</p>
        <button type="button" onClick={reset} className="mt-4 inline-flex min-h-10 items-center rounded-full bg-[#2a2fc9] px-4 text-sm font-medium text-white hover:bg-[#2226ca]">
          Try again
        </button>
      </div>
    </div>
  );
}
