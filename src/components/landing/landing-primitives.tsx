import type { ReactNode } from "react";
import { SectionReveal } from "@/components/landing/motion-primitives";

export const LANDING_WIDTH = "mx-auto w-full max-w-7xl px-6 lg:px-8";

export function LandingSection({
  id,
  children,
  className = "",
}: {
  id: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={`border-t border-rt-line/60 bg-rt-canvas ${className}`}>
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>{children}</div>
    </section>
  );
}

export function SectionEyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="font-label text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-primary">
      {children}
    </p>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  description,
  className = "",
}: {
  eyebrow: string;
  title: string;
  description?: string;
  className?: string;
}) {
  return (
    <SectionReveal className={className}>
      <SectionEyebrow>{eyebrow}</SectionEyebrow>
      <h2 className="mt-3 max-w-[896px] font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">
        {title}
      </h2>
      {description ? (
        <p className="mt-4 max-w-2xl font-body text-[18px] leading-7 text-rt-muted">
          {description}
        </p>
      ) : null}
    </SectionReveal>
  );
}

export function DemoWindow({
  label,
  trailing,
  children,
  className = "",
  topBarClassName = "min-h-12 py-2",
}: {
  label: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
  className?: string;
  topBarClassName?: string;
}) {
  return (
    <div
      className={`landing-product-window overflow-hidden border border-rt-dark-line bg-rt-dark text-rt-dark-text ${className}`}
    >
      <div className={`flex ${topBarClassName} flex-wrap items-center justify-between gap-2 border-b border-rt-dark-line bg-rt-dark-panel px-4 font-rt-mono text-xs font-medium leading-4 text-rt-dark-muted lg:px-6`}>
        <div className="flex min-w-0 items-center gap-2">{label}</div>
        {trailing ? <div className="shrink-0">{trailing}</div> : null}
      </div>
      {children}
    </div>
  );
}

export function DemoTag({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "indigo" | "green" | "blue" | "amber";
}) {
  const tones = {
    neutral: "border-rt-dark-line bg-rt-dark-high text-rt-dark-muted",
    indigo: "border-rt-dark-line bg-rt-dark-high text-rt-lavender",
    green: "border-rt-dark-line bg-rt-dark-high text-rt-node-data",
    blue: "border-rt-dark-line bg-rt-dark-high text-rt-node-api",
    amber: "border-rt-dark-line bg-rt-dark-high text-rt-node-ui",
  } as const;

  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-1 font-rt-mono text-xs leading-4 tabular-nums ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function NodeDot({
  type,
  className = "",
}: {
  type: "ui" | "api" | "service" | "data";
  className?: string;
}) {
  const colors = {
    ui: "bg-rt-node-ui",
    api: "bg-rt-node-api",
    service: "bg-rt-node-service",
    data: "bg-rt-node-data",
  } as const;

  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${colors[type]} ${className}`} />;
}

export function CodeExcerpt({
  path,
  line,
  children,
  className = "",
}: {
  path: string;
  line?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 overflow-hidden rounded-md border border-rt-dark-line bg-rt-dark-dim ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-rt-dark-line bg-rt-dark-raised px-4 py-2 font-rt-mono text-[13px] text-rt-dark-muted">
        <span className="min-w-0 break-all">{path}</span>
        {line ? <span className="shrink-0 text-rt-lavender">{line}</span> : null}
      </div>
      <pre className="overflow-x-auto whitespace-pre px-4 py-4 font-rt-mono text-[13px] leading-6 text-rt-dark-text">
        {children}
      </pre>
    </div>
  );
}
