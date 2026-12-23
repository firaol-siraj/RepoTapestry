import localFont from "next/font/local";
import { HeroSection } from "@/components/landing/hero-section";
import { LandingCtaSection, LandingFooter } from "@/components/landing/landing-deferred-sections";
import { LandingNavbar } from "@/components/landing/landing-navbar";
import { AiInvestigationsSection } from "@/components/landing/sections/ai-investigations-section";
import { ArchitectureIntelligenceSection } from "@/components/landing/sections/architecture-intelligence-section";
import { HowItWorksSection } from "@/components/landing/sections/how-it-works-section";
import { ProblemSection } from "@/components/landing/sections/problem-section";
import { RepositoryEvolutionSection } from "@/components/landing/sections/repository-evolution-section";
import { SolutionSection } from "@/components/landing/sections/solution-section";

const overpass = localFont({ src: "./fonts/Overpass-latin.woff2", weight: "400 700", variable: "--font-overpass", display: "swap" });
const commissioner = localFont({ src: "./fonts/Commissioner-latin.woff2", weight: "400 700", variable: "--font-commissioner", display: "swap" });
const redHatMono = localFont({ src: "./fonts/RedHatMono-latin.woff2", weight: "400 700", variable: "--font-red-hat-mono", display: "swap" });

export default function Home() {
  return (
    <div className={`landing-page ${overpass.variable} ${commissioner.variable} ${redHatMono.variable} min-h-screen overflow-clip bg-rt-canvas text-rt-ink`}>
      <LandingNavbar />
      <main>
        <HeroSection />
        <ProblemSection />
        <SolutionSection />
        <ArchitectureIntelligenceSection />
        <AiInvestigationsSection />
        <RepositoryEvolutionSection />
        <HowItWorksSection />
      </main>
      <LandingCtaSection />
      <LandingFooter />
    </div>
  );
}
