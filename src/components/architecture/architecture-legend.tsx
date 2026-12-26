"use client";

import { BookOpen, X } from "lucide-react";
import {
  ALL_LAYERS,
  LAYER_META,
  SUPPORTED_EDGE_TYPES,
  SUPPORTED_SYMBOL_KINDS,
} from "@/components/architecture/architecture-constants";

interface ArchitectureLegendProps {
  open: boolean;
  onClose: () => void;
  onShowOnboarding?: () => void;
}

export function ArchitectureLegend({
  open,
  onClose,
  onShowOnboarding,
}: ArchitectureLegendProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="Architecture guide and legend"
      className="absolute right-3 top-3 z-40 w-[360px] max-w-[calc(100%-24px)] rounded-[12px] border border-[#E5E3EE] bg-white p-3.5 shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-[#E5E3EE] pb-2">
        <div className="flex items-center gap-1.5">
          <BookOpen aria-hidden="true" className="h-3.5 w-3.5 text-[#2A2FC9]" />
          <h3 className="text-[13px] leading-[18px] font-semibold text-[#14131F]">
            Architecture Guide &amp; Legend
          </h3>
        </div>
        <button
          type="button"
          aria-label="Close legend"
          onClick={onClose}
          className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[#5D5C70] hover:bg-[#F4F3FA] hover:text-[#14131F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A2FC9]"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-3 flex max-h-[65vh] flex-col gap-3 overflow-y-auto pr-0.5 text-[12px] leading-[17px]">
        {/* Modules vs Symbols */}
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-[8px] border border-[#E5E3EE] bg-[#FAF9FD] p-2">
            <p className="font-semibold text-[#14131F]">What is a module?</p>
            <p className="mt-1 text-[11px] leading-[15px] text-[#5D5C70]">
              A logical group of source files organized by directory (for example{" "}
              <span className="font-rt-mono text-[#14131F]">app</span>,{" "}
              <span className="font-rt-mono text-[#14131F]">components</span>,{" "}
              <span className="font-rt-mono text-[#14131F]">services</span>,{" "}
              <span className="font-rt-mono text-[#14131F]">lib</span>,{" "}
              <span className="font-rt-mono text-[#14131F]">api</span>). Select a module to explore its contents and connections.
            </p>
          </div>

          <div className="rounded-[8px] border border-[#E5E3EE] bg-[#FAF9FD] p-2">
            <p className="font-semibold text-[#14131F]">What is a symbol?</p>
            <p className="mt-1 text-[11px] leading-[15px] text-[#5D5C70]">
              An individual code element extracted during source analysis. Switch to{" "}
              <span className="font-medium text-[#14131F]">Symbols</span> to inspect code-level relationships:
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {SUPPORTED_SYMBOL_KINDS.map((sym) => (
                <span
                  key={sym.kind}
                  className="rounded border border-[#E5E3EE] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#14131F]"
                >
                  {sym.label}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Layer Colors */}
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
            What do the colors mean?
          </p>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {ALL_LAYERS.map((layerId) => {
              const meta = LAYER_META[layerId];
              return (
                <li key={layerId} className="flex items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: meta.dotColor }}
                  />
                  <div>
                    <span className="font-medium text-[#14131F]">{meta.label}</span>
                    <span className="text-[#5D5C70]"> — {meta.description}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Connecting Lines */}
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5D5C70]">
            What do connecting lines mean?
          </p>
          <p className="mt-1 text-[11px] leading-[15px] text-[#5D5C70]">
            Arrows point from the source (dependent) to the target it uses. Click any line to inspect the underlying source code.
          </p>
          <div className="mt-2 flex flex-col gap-1.5 rounded-[8px] border border-[#E5E3EE] bg-[#FAF9FD] p-2">
            <div className="flex items-center gap-2 text-[11px]">
              <span className="h-[2px] w-6 shrink-0 bg-[#2A2FC9]" />
              <span className="font-medium text-[#14131F]">Solid line</span>
              <span className="text-[#5D5C70]">— Verified from direct AST evidence</span>
            </div>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="h-[2px] w-6 shrink-0 border-t-2 border-dashed border-[#2A2FC9]" />
              <span className="font-medium text-[#14131F]">Dashed line</span>
              <span className="text-[#5D5C70]">— Inferred or indirect relationship</span>
            </div>
          </div>
          <ul className="mt-2 flex flex-col gap-1 text-[11px]">
            {SUPPORTED_EDGE_TYPES.map((edge) => (
              <li key={edge.type} className="flex items-baseline gap-1.5">
                <span className="font-rt-mono text-[10px] font-semibold text-[#2A2FC9]">
                  {edge.type}
                </span>
                <span className="text-[#5D5C70]">— {edge.description}</span>
              </li>
            ))}
          </ul>
        </div>

        {onShowOnboarding ? (
          <div className="border-t border-[#E5E3EE] pt-2">
            <button
              type="button"
              onClick={() => {
                onShowOnboarding();
                onClose();
              }}
              className="text-[11px] font-medium text-[#2A2FC9] hover:underline"
            >
              Show getting started guide
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
