import Link from "next/link";
import { ArrowRight, Play } from "lucide-react";
import { RepoTapestryLogo } from "@/components/landing/logo";
import { SectionReveal } from "@/components/landing/motion-primitives";
import { LANDING_WIDTH } from "@/components/landing/landing-primitives";

const PRODUCT_LINKS = [
  ["Architecture", "#architecture"],
  ["AI investigations", "#ai-investigations"],
  ["Repository analysis", "#solution"],
  ["Repository evolution", "#repository-evolution"],
  ["How it works", "#how-it-works"],
] as const;

export function LandingCtaSection() {
  return (
    <section id="get-started" className="border-t border-rt-dark-line/60 bg-rt-cta text-rt-dark-text">
      <div className={`${LANDING_WIDTH} py-16 text-center lg:py-28`}>
        <SectionReveal className="mx-auto flex max-w-4xl flex-col items-center gap-6">
          <h2 className="font-headline text-[32px] font-bold leading-[38px] text-rt-dark-text md:text-[56px] md:leading-[62px] md:tracking-[-1.4px]">
            Your codebase has a bigger picture.<br className="hidden sm:block" />See it.
          </h2>
          <p className="max-w-2xl font-body text-lg leading-7 text-rt-dark-muted">
            Connect your repository and discover the architecture, relationships and insights hidden across your codebase.
          </p>
          <div className="flex flex-wrap justify-center gap-4 pt-2">
            <Link href="/sign-up" className="inline-flex items-center justify-center gap-2 rounded-md bg-rt-indigo px-6 py-2 font-label text-sm font-medium text-white transition-colors duration-[120ms] ease-state-change hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender focus-visible:ring-offset-2 focus-visible:ring-offset-rt-cta">
              Get started with GitHub <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
            <a href="#how-it-works" className="inline-flex items-center justify-center gap-2 rounded-md border border-rt-dark-line bg-rt-dark-raised px-6 py-2 font-label text-sm font-medium text-rt-dark-text transition-colors duration-[120ms] ease-state-change hover:bg-rt-dark-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender">
              <Play aria-hidden="true" className="h-4 w-4" /> See how it works
            </a>
          </div>
        </SectionReveal>
      </div>
    </section>
  );
}

export function LandingFooter() {
  return (
    <footer className="border-t border-rt-dark-line/60 bg-rt-dark-dim text-rt-dark-muted">
      <div className={`${LANDING_WIDTH} pb-12 pt-16`}>
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-5">
            <RepoTapestryLogo href="#top" variant="dark" size="footer" />
            <p className="mt-3 max-w-[380px] font-body text-[15px] leading-[22px] text-rt-dark-muted">Understand how your code connects.</p>
          </div>

          <div className="grid grid-cols-2 gap-x-8 gap-y-8 sm:grid-cols-3 lg:col-span-7 lg:gap-8">
            <div>
              <h3 className="font-label text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-lavender">Product</h3>
              <ul className="mt-4 space-y-2 font-body text-[15px] leading-[22px]">
                {PRODUCT_LINKS.map(([label, href]) => (
                  <li key={label}><a className="transition-colors duration-[120ms] ease-state-change hover:text-rt-dark-text" href={href}>{label}</a></li>
                ))}
              </ul>
            </div>

            <div>
              <h3 className="font-label text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-lavender">Resources</h3>
              <ul className="mt-4 space-y-2 font-body text-[15px] leading-[22px]">
                <li>Documentation</li>
                <li>GitHub</li>
              </ul>
            </div>

            <div>
              <h3 className="font-label text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-lavender">Company</h3>
              <ul className="mt-4 space-y-2 font-body text-[15px] leading-[22px]">
                <li>About</li>
                <li>Contact</li>
              </ul>
            </div>
          </div>
        </div>

        <div className="mt-8 overflow-hidden border-t border-rt-dark-line/40 pt-8 text-center">
          <span className="block whitespace-nowrap font-headline text-[clamp(3.05rem,13.4vw,10.9rem)] font-bold leading-none tracking-[-0.025em] text-rt-wordmark">RepoTapestry</span>
        </div>

        <div className="flex flex-col gap-4 border-t border-rt-dark-line/40 pt-6 font-body text-[13px] leading-[18px] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-4">
            <span>© 2026 RepoTapestry</span>
            <span>Privacy</span>
            <span>Terms</span>
          </div>
          <span>Built for people who build software.</span>
        </div>
      </div>
    </footer>
  );
}
