import { SectionReveal } from "@/components/landing/motion-primitives";
import { DemoWindow, LANDING_WIDTH, NodeDot, SectionEyebrow } from "@/components/landing/landing-primitives";

const BEFORE = [
  { module: "checkout-gateway", type: "api", detail: "Routes all payment & refund webhooks → billing-engine" },
  { module: "billing-engine", type: "service", detail: "Owns invoicing + processRefund() → ledger-postgres, webhook-worker" },
  { module: "No dedicated refund module", type: null, status: "—", detail: "", empty: true },
  { module: "ledger-postgres", type: "data", detail: "Written directly by billing-engine" },
] as const;

const AFTER = [
  { module: "checkout-gateway", type: "api", status: "Rerouted", detail: "Payments → billing-engine · Refunds → refund-service" },
  { module: "billing-engine", type: "service", status: "Modified", detail: "Invoicing only; processRefund() extracted" },
  { module: "refund-service", type: "service", status: "Added", detail: "New service owning processRefund() → ledger-postgres, webhook-worker", added: true },
  { module: "ledger-postgres", type: "data", status: "Caller changed", detail: "Now called by refund-service" },
] as const;

function ChangeRow({
  row,
  after = false,
}: {
  row: (typeof BEFORE)[number] | (typeof AFTER)[number];
  after?: boolean;
}) {
  const isEmpty = "empty" in row && row.empty;
  const isAdded = "added" in row && row.added;
  const status = "status" in row ? row.status : undefined;
  const moduleType = row.type as "ui" | "api" | "service" | "data" | null;
  return (
    <div className={`rounded-sm border p-4 font-rt-mono text-xs leading-[18px] ${isEmpty ? "border-dashed border-rt-dark-line bg-rt-dark-dim text-rt-dark-muted" : isAdded ? "border-2 border-rt-success/80 bg-rt-dark-high" : "border-rt-dark-line bg-rt-dark-raised"} ${!after && isEmpty ? "opacity-70" : ""}`}>
      <div className="flex items-center justify-between gap-4">
        <span className="flex min-w-0 items-center gap-2 text-rt-dark-text">
          {moduleType ? <NodeDot type={moduleType} /> : null}
          <span className="truncate">{row.module}</span>
        </span>
        {status ? <span className={`shrink-0 ${isAdded ? "text-rt-success" : "text-rt-lavender"}`}>{status}</span> : null}
      </div>
      {!isEmpty ? <p className="mt-1 text-rt-dark-muted">{row.detail}</p> : null}
    </div>
  );
}

export function RepositoryEvolutionSection() {
  return (
    <section id="repository-evolution" className="border-t border-rt-line/60 bg-rt-canvas">
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>
        <SectionReveal>
          <div className="grid grid-cols-1 items-end gap-4 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-7">
              <SectionEyebrow>Repository evolution</SectionEyebrow>
              <h2 className="mt-3 font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">Your architecture doesn&apos;t stand still.<br />Neither should your understanding.</h2>
            </div>
            <p className="font-body text-lg leading-7 text-rt-muted lg:col-span-5">
              Track how your repository evolves across revisions. Explore architectural changes, discover affected components and understand how the structure of your software develops over time.
            </p>
          </div>
        </SectionReveal>

        <SectionReveal className="mt-12">
          <DemoWindow
            className="rounded-[6px]"
            label={<><span>acme/checkout-platform</span><span className="text-rt-dark-muted">·</span><span>Architecture Diff</span></>}
            trailing={<span className="flex items-center gap-8 font-rt-mono text-[13px] text-rt-dark-muted"><span>Illustrative comparison</span><span className="text-rt-lavender">a4f9c21 → d83e109</span></span>}
          >
            <div className="grid min-w-0 grid-cols-1 lg:grid-cols-2">
              <div className="min-w-0 bg-rt-dark-dim p-4 sm:p-6 lg:p-8">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-rt-dark-rule pb-3">
                  <h3 className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Before — Revision A</h3>
                  <span className="rounded-sm border border-rt-dark-line bg-rt-dark-high px-2 py-1 font-rt-mono text-xs text-rt-dark-muted">a4f9c21 · 4 of 8 modules</span>
                </div>
                <div className="mt-4 space-y-2">{BEFORE.map((row) => <ChangeRow key={row.module} row={row} />)}</div>
              </div>
              <div className="min-w-0 border-t border-rt-dark-line bg-rt-dark-panel p-4 sm:p-6 lg:border-l lg:border-t-0 lg:p-8">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-rt-dark-line pb-3">
                  <h3 className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-lavender">After — Revision B</h3>
                  <span className="rounded-sm border border-rt-lavender bg-rt-dark-high px-2 py-1 font-rt-mono text-xs text-rt-lavender">d83e109 · 5 of 9 modules</span>
                </div>
                <div className="mt-4 space-y-2">{AFTER.map((row) => <ChangeRow key={row.module} row={row} after />)}</div>
              </div>
            </div>
          </DemoWindow>
        </SectionReveal>
      </div>
    </section>
  );
}
