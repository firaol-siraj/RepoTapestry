import { SectionReveal } from "@/components/landing/motion-primitives";
import { LANDING_WIDTH, SectionEyebrow } from "@/components/landing/landing-primitives";

const STEPS = [
  { number: "01", title: "Connect a repository", text: "Authorize GitHub and select the repository you want to understand.", kind: "connect" },
  { number: "02", title: "Analyze the codebase", text: "RepoTapestry examines the source code and identifies important components and relationships.", kind: "analyze" },
  { number: "03", title: "Explore the architecture", text: "Explore the connected architecture and trace how modules depend on one another.", kind: "explore" },
  { number: "04", title: "Investigate with AI", text: "Ask questions about your codebase and inspect the source evidence behind the answers.", kind: "investigate" },
] as const;

function StepDemo({ kind }: { kind: (typeof STEPS)[number]["kind"] }) {
  if (kind === "connect") {
    return (
      <div className="h-[192px] overflow-hidden rounded-[4px] border border-rt-dark-line bg-rt-dark font-rt-mono text-xs text-rt-dark-muted">
        <div className="flex h-[32px] items-center justify-between border-b border-rt-dark-line bg-rt-dark-raised px-2.5"><span>GitHub · acme</span><span className="text-rt-lavender">Authorized</span></div>
        <div className="space-y-2 p-2.5">
          {[["checkout-platform", "Selected"], ["design-tokens", "main"], ["docs-site", "main"]].map(([repo, branch], index) => <div key={repo} className={`flex h-[33px] items-center justify-between gap-2 rounded-[4px] border px-2.5 ${index === 0 ? "border-rt-lavender bg-rt-dark-high text-rt-dark-text" : "border-rt-dark-rule bg-rt-dark text-rt-dark-muted"}`}><span className="truncate">{repo}</span><span className="shrink-0">{branch}</span></div>)}
        </div>
      </div>
    );
  }
  if (kind === "analyze") {
    return (
      <div className="h-[192px] overflow-hidden rounded-[4px] border border-rt-dark-line bg-rt-dark font-rt-mono text-xs text-rt-dark-muted">
        <div className="flex h-[32px] items-center justify-between border-b border-rt-dark-line bg-rt-dark-raised px-2.5"><span>Indexer</span><span>AST + graph</span></div>
        <div className="divide-y divide-rt-dark-rule px-2.5">
          {[["webhook-handler.ts", "API"], ["refund.ts", "Service"], ["ledger.ts", "Data"]].map(([file, kind]) => <div key={file} className="flex h-[33px] items-center justify-between gap-2"><span className="truncate text-rt-dark-text">{file}</span><span className={kind === "API" ? "text-rt-node-api" : kind === "Data" ? "text-rt-node-data" : "text-rt-node-service"}>{kind}</span></div>)}
        </div>
        <div className="flex h-[32px] items-center border-t border-rt-dark-line bg-rt-dark-raised px-2.5">Modules &amp; call paths mapped</div>
      </div>
    );
  }
  if (kind === "explore") {
    return (
      <div className="h-[192px] overflow-hidden rounded-[4px] border border-rt-dark-line bg-rt-dark p-2 font-rt-mono text-xs text-rt-dark-muted">
        <div className="flex items-center justify-between"><span>Dependency trace</span><span className="text-rt-lavender">2 hops</span></div>
        <div className="mt-3 space-y-2">
          {[["checkout-gateway", "api"], ["billing-engine", "service"], ["ledger-postgres", "data"]].map(([label, type], index) => <div key={label} className={`flex h-[32px] items-center justify-between rounded-[4px] border px-2.5 ${index === 1 ? "border-rt-lavender bg-rt-dark-high" : "border-rt-dark-line bg-rt-dark-raised"}`}><span className="flex min-w-0 items-center gap-2 truncate text-rt-dark-text"><span className={`h-2 w-2 rounded-full ${type === "api" ? "bg-rt-node-api" : type === "data" ? "bg-rt-node-data" : "bg-rt-node-service"}`} />{label}</span><span className="text-rt-lavender">↓</span></div>)}
        </div>
      </div>
    );
  }
  return (
    <div className="h-[192px] overflow-hidden rounded-[4px] border border-rt-dark-line bg-rt-dark p-2 font-rt-mono text-xs text-rt-dark-muted">
      <div className="flex items-center justify-between gap-2"><span>AI Investigation</span><span className="text-rt-lavender">2 files</span></div>
      <p className="mt-3 border-b border-rt-dark-line pb-2 leading-[18px] text-rt-dark-text">&quot;Why does a failed payment create a negative entry?&quot;</p>
      <p className="mt-2 leading-[18px]">processRefund() writes an offsetting row when a settlement hold is open.</p>
      <div className="mt-2 flex flex-wrap gap-1.5"><span className="rounded-[4px] border border-rt-dark-line px-1.5 py-1">refund.ts · L108</span><span className="rounded-[4px] border border-rt-dark-line px-1.5 py-1">ledger.ts · L27</span></div>
    </div>
  );
}

export function HowItWorksSection() {
  return (
    <section id="how-it-works" className="border-t border-rt-line/60 bg-rt-canvas">
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>
        <SectionReveal>
          <div className="grid grid-cols-1 items-end gap-4 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-7">
              <SectionEyebrow>How it works</SectionEyebrow>
              <h2 className="mt-3 font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">From repository to<br />understanding, in four steps.</h2>
            </div>
            <p className="pb-1 font-body text-lg leading-7 text-rt-muted lg:col-span-5">
              Connect your codebase, let RepoTapestry map its structure, and start exploring how your code fits together.
            </p>
          </div>
        </SectionReveal>

        <div className="relative mt-12 grid grid-cols-1 gap-x-8 gap-y-9 md:grid-cols-2 lg:grid-cols-4 lg:gap-x-6">
          <div aria-hidden="true" className="absolute left-0 right-0 top-3 hidden h-px bg-rt-line lg:block" />
          {STEPS.map((step) => (
            <article key={step.number} className="relative min-w-0">
              <div className="relative z-10 grid h-8 w-[43px] place-items-center rounded-sm border border-rt-line bg-rt-canvas font-rt-mono text-xs font-semibold text-rt-primary">{step.number}</div>
              <div className="mt-4 flex min-h-[88px] flex-col gap-1">
                <h3 className="font-headline text-xl font-semibold leading-7 text-rt-ink">{step.title}</h3>
                <p className="font-body text-[13px] leading-[18px] text-rt-muted">{step.text}</p>
              </div>
              <StepDemo kind={step.kind} />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
