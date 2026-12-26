"use client";

import { Compass, Layers, Network, Sparkles, X } from "lucide-react";

interface ArchitectureOnboardingProps {
  onDismiss: () => void;
  onOpenLegend: () => void;
}

const STEPS = [
  {
    step: "1",
    title: "Explore modules",
    description: "Understand the major parts of your repository and their architectural layers.",
    icon: Layers,
  },
  {
    step: "2",
    title: "Inspect relationships",
    description: "Click any node or connecting line to see dependencies, dependents, and source evidence.",
    icon: Network,
  },
  {
    step: "3",
    title: "Explore symbols",
    description: "Switch to Symbols mode to trace individual functions, classes, and components.",
    icon: Sparkles,
  },
] as const;

export function ArchitectureOnboarding({
  onDismiss,
  onOpenLegend,
}: ArchitectureOnboardingProps) {
  return (
    <section
      aria-label="Understanding this architecture"
      className="dash-card shrink-0 border-[#C7CBF7] bg-[#FAF9FD] px-4 py-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#C7CBF7] bg-[#EEF0FF] text-[#2A2FC9]">
            <Compass aria-hidden="true" className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-[13px] leading-[18px] font-semibold text-[#14131F]">
              Explore your codebase architecture
            </h2>
            <p className="mt-0.5 text-[12px] leading-[17px] text-[#5D5C70]">
              Your repository has been analyzed and organized into architectural groups. Explore how its modules connect, inspect individual code symbols, and trace dependencies.
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenLegend}
            className="rounded-[6px] border border-[#E5E3EE] bg-white px-2 py-1 text-[11px] font-medium text-[#14131F] transition-colors hover:bg-[#F4F3FA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
          >
            View legend
          </button>
          <button
            type="button"
            aria-label="Dismiss architecture guide"
            onClick={onDismiss}
            className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[#5D5C70] transition-colors hover:bg-[#EFECF9] hover:text-[#14131F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
        {STEPS.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.step}
              className="flex items-start gap-2 rounded-[8px] border border-[#E5E3EE] bg-white px-2.5 py-2"
            >
              <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#EEF0FF] font-rt-mono text-[11px] font-semibold text-[#2A2FC9]">
                {item.step}
              </span>
              <div className="min-w-0">
                <p className="flex items-center gap-1 text-[12px] leading-[16px] font-medium text-[#14131F]">
                  <Icon aria-hidden="true" className="h-3 w-3 text-[#5D5C70]" />
                  <span>{item.title}</span>
                </p>
                <p className="mt-0.5 text-[11px] leading-[15px] text-[#5D5C70]">
                  {item.description}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
