import { SectionReveal } from "@/components/landing/motion-primitives";
import { DemoWindow, LANDING_WIDTH, SectionEyebrow } from "@/components/landing/landing-primitives";
import { SolutionExplorer } from "@/components/landing/sections/solution-explorer";

export function SolutionSection() {
  return (
    <section id="solution" className="border-t border-rt-line/60 bg-rt-canvas-low">
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>
        <SectionReveal>
          <div className="grid grid-cols-1 items-end gap-4 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-7">
              <SectionEyebrow>The solution</SectionEyebrow>
              <h2 className="mt-3 font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">Your entire codebase. One connected view.</h2>
            </div>
            <p className="font-body text-lg leading-7 text-rt-muted lg:col-span-5">
              RepoTapestry transforms repository source code into an explorable architecture graph, connecting files, modules and dependencies so you can understand how everything works together.
            </p>
          </div>
        </SectionReveal>

        <SectionReveal className="mt-12">
          <DemoWindow
            className="rounded-2xl"
            label={<><span>acme/checkout-platform</span><span className="text-rt-dark-muted">·</span><span>Architecture Explorer</span></>}
            trailing={<span className="font-rt-mono text-[13px] text-rt-lavender">&quot;Where are refund ledger entries written?&quot;</span>}
          >
            <SolutionExplorer />
          </DemoWindow>
        </SectionReveal>

        <div className="mt-8 grid grid-cols-1 border-y border-rt-line md:grid-cols-3">
          {[
            ["01 — Scattered context", "See", "Bring repository information into one architectural view."],
            ["02 — Hidden relationships", "Trace", "Discover how modules and dependencies connect."],
            ["03 — Slow investigations", "Investigate", "Find explanations supported by source evidence."],
          ].map(([label, action, text], index) => (
            <div key={label} className={`flex flex-col gap-2 py-6 md:px-6 ${index > 0 ? "border-t border-rt-line md:border-l md:border-t-0" : "md:pl-0"} ${index === 2 ? "md:pr-0" : ""}`}>
              <div className="flex items-center justify-between gap-3 font-rt-mono text-xs font-semibold uppercase leading-4 tracking-[0.1em]">
                <span className="text-rt-muted">{label}</span><span className="text-rt-primary">{action}</span>
              </div>
              <p className="font-headline text-xl font-semibold leading-7 text-rt-ink">{text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
