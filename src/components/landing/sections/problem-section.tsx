import { StaggerGrid, StaggerItem } from "@/components/landing/motion-primitives";
import { LANDING_WIDTH, SectionEyebrow } from "@/components/landing/landing-primitives";

const PROBLEMS = [
  { number: "01", label: "Scattered context", text: "Relevant information is distributed across files, folders and modules." },
  { number: "02", label: "Hidden relationships", text: "Connections between functionality are difficult to discover." },
  { number: "03", label: "Slow investigations", text: "Tracing unfamiliar functionality requires piecing together information manually." },
] as const;

const CANDIDATES = [
  { path: "services/billing-engine/src/refund.ts — processRefund()", code: "await billingQueue.enqueue('refund.requested', { id, amt });", state: "candidate", style: "sm:w-[91.6%]" },
  { path: "data/ledger-postgres/src/ledger.ts — createEntry()", code: "return db.insert(ledgerEntries).values({ accountId, delta });", state: "candidate", style: "sm:ml-auto sm:w-[83.3%]" },
  { path: "api/checkout-gateway/src/webhook-handler.ts — handle…", code: "if (event.type === 'charge.refunded') syncBilling(event);", state: "caller unclear", style: "sm:mx-auto sm:w-3/4" },
  { path: "legacy/refunds.ts — writeRefund()", code: "legacyDb.query('INSERT INTO refunds_v1 VALUES ($1)', [id]);", state: "still active?", style: "sm:w-2/3" },
  { path: "workers/webhook-worker/consumer.ts — processMessage()", code: "if (msg.topic === 'refund.settled') ledger.post(msg);", state: "indirect", style: "sm:ml-auto sm:w-[83.3%]" },
] as const;

function CandidateMatch({ path, code, state, style, index }: (typeof CANDIDATES)[number] & { index: number }) {
  const muted = index >= 3;
  return (
    <StaggerItem className={`w-full rounded-md border p-4 ${muted ? "border-rt-line border-dashed bg-rt-canvas-high" : "border-rt-line bg-rt-white"} ${style}`}>
      <div className="flex items-center justify-between gap-3 font-rt-mono text-[13px] leading-[18px] text-rt-muted">
        <span className="min-w-0 truncate">{path}</span>
        <span className="shrink-0">{state}</span>
      </div>
      <pre className="mt-1 overflow-x-auto whitespace-pre font-rt-mono text-[13px] leading-[18px] text-rt-muted">{code}</pre>
    </StaggerItem>
  );
}

export function ProblemSection() {
  return (
    <section id="problem" className="border-t border-rt-line/60 bg-rt-canvas">
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>
        <div className="max-w-[896px]">
          <SectionEyebrow>The problem</SectionEyebrow>
          <h2 className="mt-3 font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">
            The bigger the codebase, the harder<br className="hidden sm:block" /> it gets to see the whole picture.
          </h2>
          <p className="mt-4 max-w-2xl font-body text-lg leading-7 text-rt-muted">The answer exists. It&apos;s just spread across your repository.</p>
        </div>

        <div className="mt-12 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-12">
          <div className="min-w-0 rounded-xl border border-rt-line bg-rt-canvas-low p-4 sm:p-6 lg:col-span-8">
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-rt-line pb-4">
              <div className="min-w-0">
                <p className="font-rt-mono text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-muted">Manual search · acme/checkout-platform</p>
                <h3 className="mt-2 font-headline text-[28px] font-semibold leading-[34px] text-rt-ink">&quot;Where are refund ledger entries written?&quot;</h3>
              </div>
              <span className="shrink-0 rounded-md border border-rt-line bg-rt-white px-2.5 py-1 font-rt-mono text-xs leading-4 text-rt-muted">5 unverified matches</span>
            </div>
            <StaggerGrid className="mt-6 space-y-4">
              {CANDIDATES.map((candidate, index) => <CandidateMatch key={candidate.path} {...candidate} index={index} />)}
            </StaggerGrid>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-rt-line pt-4 font-body text-sm leading-5 text-rt-muted">
              <span>Which one writes the ledger entry?</span>
              <span className="font-rt-mono text-xs text-rt-ink">Still unconfirmed.</span>
            </div>
          </div>

          <StaggerGrid className="grid content-stretch border-y border-rt-line lg:col-span-4">
            {PROBLEMS.map((problem) => (
              <StaggerItem key={problem.number} className="flex min-h-[132px] flex-col justify-center gap-1 border-b border-rt-line py-6 last:border-b-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-rt-mono text-xs font-medium uppercase leading-4 tracking-[0.1em] text-rt-primary">{problem.number} — {problem.label}</p>
      
                </div>
                <p className="font-body text-[15px] leading-[22px] text-rt-muted">{problem.text}</p>
              </StaggerItem>
            ))}
          </StaggerGrid>
        </div>

        <p className="mt-8 border-t border-rt-line/60 pt-8 font-headline text-xl font-light leading-7 tracking-[-0.25px] text-rt-dark-rule">Your codebase is connected. Your view of it should be too.</p>
      </div>
    </section>
  );
}
