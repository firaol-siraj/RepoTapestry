import { SectionReveal } from "@/components/landing/motion-primitives";
import { LANDING_WIDTH, SectionEyebrow } from "@/components/landing/landing-primitives";
import { ArchitectureIntelligenceDemo } from "@/components/landing/sections/architecture-intelligence-demo";
import { DemoScrollReveal } from "@/components/landing/scroll-reveal";

export function ArchitectureIntelligenceSection() {
  return (
    <section id="architecture" className="border-t border-rt-line/60 bg-rt-canvas">
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>
        <SectionReveal>
          <div className="grid grid-cols-1 items-end gap-4 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-7">
              <SectionEyebrow>Architecture intelligence</SectionEyebrow>
              <h2 className="mt-3 max-w-[760px] font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">See the architecture<br className="hidden lg:block" /> behind every line of code.</h2>
            </div>
            <p className="font-body text-lg leading-7 text-rt-muted lg:col-span-5">
              Explore how your repository is structured, discover dependencies between components, and navigate the relationships that shape your software.
            </p>
          </div>
        </SectionReveal>
        <SectionReveal className="mt-12">
          <DemoScrollReveal delay={140}>
            <ArchitectureIntelligenceDemo />
          </DemoScrollReveal>
        </SectionReveal>
        <p className="mt-8 font-body text-[15px] leading-[22px] text-rt-muted">Select any module to see what uses it and what it depends on.</p>
      </div>
    </section>
  );
}
