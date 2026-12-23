"use client";

import { useState } from "react";
import { SectionReveal } from "@/components/landing/motion-primitives";
import { DemoWindow, LANDING_WIDTH, NodeDot, SectionEyebrow } from "@/components/landing/landing-primitives";
import { DemoScrollReveal } from "@/components/landing/scroll-reveal";

const FINDINGS = [
  {
    number: "01",
    text: "checkout-gateway receives the charge.failed webhook and forwards the payment ID to reconcileFailure().",
    cite: "webhook-handler.ts · L42",
    evidence: 0,
  },
  {
    number: "02",
    text: "billing-engine checks whether the payment holds a pending_settlement status in the active billing session.",
    cite: "refund.ts · L108",
    evidence: 1,
  },
  {
    number: "03",
    text: "If a hold exists, processRefund() writes an offsetting negative row in ledger-postgres via createEntry().",
    cite: "ledger.ts · L27",
    evidence: 2,
  },
  {
    number: "04",
    text: "After the ledger write commits, billing-engine publishes refund.settled for downstream workers.",
    cite: "refund.ts · L108",
    evidence: 1,
  },
] as const;

const EVIDENCE = [
  {
    path: "api/checkout-gateway/src/webhook-handler.ts",
    line: "L42",
    module: "checkout-gateway",
    code: "if (event.type === 'charge.failed') {\n  return billingClient.reconcileFailure(\n    event.data.paymentId\n  );\n}",
  },
  {
    path: "services/billing-engine/src/refund.ts",
    line: "L108",
    module: "billing-engine",
    code: "if (hold?.status === 'pending_settlement') {\n  await ledger.createEntry({\n    accountId: hold.accountId,\n    delta: -hold.amount,\n  });\n  await events.publish('refund.settled', {\n    paymentId\n  });\n}",
  },
  {
    path: "data/ledger-postgres/src/ledger.ts",
    line: "L27",
    module: "ledger-postgres",
    code: "return db.insert(ledgerEntries).values({\n  accountId: entry.accountId,\n  delta: entry.delta\n});",
  },
] as const;

function EvidenceBlock({
  path,
  line,
  code,
  selected,
  onSelect,
}: {
  path: string;
  line: string;
  code: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`rt-interactive-card block w-full overflow-hidden rounded-[4px] border text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender ${selected ? "border-rt-lavender shadow-[0_0_0_1px_rgba(191,194,255,0.14)]" : "border-rt-dark-line hover:border-rt-lavender/70"}`}
    >
      <span className="flex items-center justify-between gap-3 border-b border-rt-dark-line bg-rt-dark-panel px-4 py-1 font-rt-mono text-xs leading-4 text-rt-dark-text">
        <span className="truncate">{path}</span>
        <span className="shrink-0 text-rt-lavender">{line}</span>
      </span>
      <pre className="overflow-x-auto whitespace-pre bg-rt-dark-panel px-4 py-3 font-rt-mono text-xs leading-[1.625] text-rt-dark-muted">
        {code}
      </pre>
    </button>
  );
}

export function AiInvestigationsSection() {
  const [selectedEvidence, setSelectedEvidence] = useState(1);
  const [selectedFinding, setSelectedFinding] = useState(1);

  return (
    <section id="ai-investigations" className="border-t border-rt-line/60 bg-rt-canvas-low">
      <div className={`${LANDING_WIDTH} pb-16 pt-12 lg:pt-16`}>
        <SectionReveal>
          <div className="grid grid-cols-1 items-end gap-4 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-7">
              <SectionEyebrow>AI investigations</SectionEyebrow>
              <h2 className="mt-3 font-headline text-[28px] font-semibold leading-[34px] tracking-[-0.35px] text-rt-ink md:text-[36px] md:leading-[42px] md:tracking-[-0.75px]">Ask your codebase.<br />Get answers grounded in code.</h2>
            </div>
            <p className="font-body text-lg leading-7 text-rt-muted lg:col-span-5">
              Investigate unfamiliar functionality using AI-powered analysis that connects architectural context, source code and relevant evidence.
            </p>
          </div>
        </SectionReveal>

        <SectionReveal className="mt-12">
          <DemoScrollReveal delay={200}>
            <DemoWindow
              className="rounded-[6px] rt-demo-panel"
              topBarClassName="min-h-8 py-1"
              label={<><span>acme/checkout-platform</span><span className="text-rt-dark-muted">·</span><span>AI Investigation</span></>}
              trailing={<span className="font-rt-mono text-xs text-rt-dark-muted">Illustrative investigation</span>}
            >
              <div className="grid min-w-0 grid-cols-1 lg:grid-cols-12">
                <div className="min-w-0 bg-rt-dark-panel p-4 sm:p-6 lg:col-span-7 lg:p-8">
                  <div className="rounded-sm border border-rt-dark-line bg-rt-dark-raised p-4 lg:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-lavender">Investigation question</p>
                      <span className="font-rt-mono text-xs text-rt-dark-muted">Entry: charge.failed</span>
                    </div>
                    <p className="mt-2 font-headline text-lg font-semibold leading-6 text-rt-dark-text">&quot;Why does a failed payment create a negative ledger entry?&quot;</p>
                  </div>

                  <div className="mt-6 flex items-center justify-between gap-3 border-b border-rt-dark-line pb-2 font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">
                    <span>Investigation findings</span><span className="font-normal normal-case tracking-normal">4-step trace</span>
                  </div>
                  <p className="mt-3 font-body text-base leading-7 text-rt-dark-text">A failed charge writes an offsetting entry only when a settlement hold is still open.</p>
                  <div className="mt-1 divide-y divide-rt-dark-rule">
                    {FINDINGS.map((finding, index) => (
                      <button
                        key={finding.number}
                        type="button"
                        aria-current={selectedFinding === index ? "step" : undefined}
                        onClick={() => {
                          setSelectedFinding(index);
                          setSelectedEvidence(finding.evidence);
                        }}
                        className={`rt-interactive-card grid w-full gap-2 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-rt-lavender sm:grid-cols-[20px_minmax(0,1fr)_max-content] sm:items-start sm:gap-2 ${selectedFinding === index ? "bg-rt-dark-high/45" : "hover:bg-rt-dark-high/35"}`}
                      >
                        <span className="font-rt-mono text-xs text-rt-lavender">{finding.number}</span>
                        <span className="font-body text-[13px] leading-[18px] text-rt-dark-muted">{finding.text}</span>
                        <span className="font-rt-mono text-xs text-rt-dark-muted sm:text-right">{finding.cite}</span>
                      </button>
                    ))}
                  </div>

                  <div className="mt-4 border-t border-rt-dark-line pt-3">
                    <div className="flex items-center justify-between gap-2 font-rt-mono text-xs font-semibold uppercase tracking-[0.08em] text-rt-dark-muted">
                      <span>Connected repository context</span><span className="font-normal normal-case tracking-normal">3 modules</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {EVIDENCE.map((item, index) => (
                        <span key={item.module} className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={selectedEvidence === index}
                            onClick={() => {
                              setSelectedEvidence(index);
                              setSelectedFinding(index);
                            }}
                            className={`rt-interactive-card inline-flex items-center gap-1 rounded-sm border px-2 py-1 font-rt-mono text-xs text-rt-dark-text hover:border-rt-lavender/70 hover:bg-rt-dark-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender ${selectedEvidence === index ? "border-rt-lavender bg-rt-dark-high" : "border-rt-dark-line bg-rt-dark-raised"}`}
                          >
                            <NodeDot type={index === 0 ? "api" : index === 1 ? "service" : "data"} />{item.module}
                          </button>
                          {index < EVIDENCE.length - 1 ? <span aria-hidden="true" className="font-rt-mono text-xs text-rt-dark-muted">→</span> : null}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <aside aria-label="Source evidence" className="min-w-0 border-t border-rt-dark-line bg-rt-dark-dim p-4 sm:p-6 lg:col-span-5 lg:border-l lg:border-t-0 lg:p-6">
                  <h3 className="border-b border-rt-dark-line pb-2 font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Source evidence</h3>
                  <div className="mt-3 space-y-3">
                    {EVIDENCE.map((item, index) => (
                      <EvidenceBlock
                        key={item.path}
                        path={item.path}
                        line={item.line}
                        code={item.code}
                        selected={selectedEvidence === index}
                        onSelect={() => {
                          setSelectedEvidence(index);
                          setSelectedFinding(index);
                        }}
                      />
                    ))}
                  </div>
                </aside>
              </div>
            </DemoWindow>
          </DemoScrollReveal>
        </SectionReveal>
      </div>
    </section>
  );
}
