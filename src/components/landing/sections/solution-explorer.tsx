"use client";

import { useState } from "react";
import { DemoTag, NodeDot } from "@/components/landing/landing-primitives";

type ModuleType = "ui" | "api" | "service" | "data";

const MODULES: readonly { id: string; type: ModuleType; name: string; file: string; codeFile: string; symbol: string; excerpt: string; caller: string; callerSymbol: string }[] = [
  { id: "checkout-web", type: "ui", name: "checkout-web", file: "apps/checkout-web/src/checkout.tsx", codeFile: "src/checkout.tsx", symbol: "startCheckout()", excerpt: "await checkoutGateway.startSession(payment);", caller: "checkout-gateway →", callerSymbol: "startCheckout()" },
  { id: "checkout-gateway", type: "api", name: "checkout-gateway", file: "api/checkout-gateway/src/webhook-handler.ts", codeFile: "src/webhook-handler.ts", symbol: "handleWebhook()", excerpt: "if (event.type === 'charge.refunded') {\n  return billingClient.reconcileFailure(event.data.paymentId);\n}", caller: "← checkout-web", callerSymbol: "startCheckout()" },
  { id: "billing-engine", type: "service", name: "billing-engine", file: "services/billing-engine/src/refund.ts", codeFile: "src/refund.ts", symbol: "processRefund()", excerpt: "if (hold?.status === 'pending_settlement') {\n  await ledger.createEntry({ accountId, delta: -hold.amount });\n}", caller: "← checkout-gateway", callerSymbol: "reconcileFailure()" },
  { id: "ledger-postgres", type: "data", name: "ledger-postgres", file: "data/ledger-postgres/src/ledger.ts", codeFile: "src/ledger.ts", symbol: "createEntry()", excerpt: "export function createEntry(refund) {\n  return db.insert(ledgerEntries).values({\n    accountId: refund.accountId,\n    delta: -refund.amount,\n  });\n}", caller: "← billing-engine", callerSymbol: "processRefund()" },
  { id: "webhook-worker", type: "service", name: "webhook-worker", file: "workers/webhook-worker/src/consumer.ts", codeFile: "src/consumer.ts", symbol: "processMessage()", excerpt: "if (msg.topic === 'refund.settled') {\n  ledger.post(msg);\n}", caller: "← event-stream", callerSymbol: "refund.settled" },
] as const;

function GraphNode({
  module,
  number,
  selected,
  onSelect,
  className,
}: {
  module: (typeof MODULES)[number];
  number?: string;
  selected?: boolean;
  onSelect?: () => void;
  className: string;
}) {
  const contents = (
    <>
      <div className="flex items-center justify-between gap-2 font-rt-mono text-xs leading-4 text-rt-lavender">
        <span>{number ? `${number} · ${module.type === "service" ? "Service" : module.type === "api" ? "API" : "Data"}` : module.type.toUpperCase()}</span>
        {selected ? <span>Selected</span> : null}
      </div>
      <div className="mt-1 flex items-center gap-2 font-rt-mono text-xs leading-4 text-rt-dark-text"><NodeDot type={module.type} />{module.name}</div>
    </>
  );

  if (!onSelect) return <div className={className}>{contents}</div>;
  return <button type="button" aria-pressed={selected} onClick={onSelect} className={`${className} rt-interactive-card text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender`}>{contents}</button>;
}

export function SolutionExplorer() {
  const [selectedId, setSelectedId] = useState("ledger-postgres");
  const selected = MODULES.find((module) => module.id === selectedId) ?? MODULES[3];
  const checkoutGateway = MODULES[1];
  const billingEngine = MODULES[2];
  const ledger = MODULES[3];
  const webhookWorker = MODULES[4];

  return (
    <div className="grid min-w-0 grid-cols-1 lg:grid-cols-12">
      <aside aria-label="Example repository modules" className="min-w-0 border-b border-rt-dark-line bg-rt-dark-panel p-4 lg:col-span-3 lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between gap-2 font-rt-mono text-xs uppercase leading-4 tracking-[0.08em] text-rt-dark-muted"><span>Repository</span><span>5 of 8 modules</span></div>
        <ul className="mt-4 space-y-1 font-rt-mono text-xs">
          {MODULES.map((module) => (
            <li key={module.id}>
              <button type="button" aria-pressed={selectedId === module.id} onClick={() => setSelectedId(module.id)} className={`rt-interactive-card flex min-h-[28px] w-full items-center gap-1 rounded-md border px-2 text-left ${selectedId === module.id ? "border-rt-lavender bg-rt-dark-high text-rt-dark-text" : "border-transparent text-rt-dark-muted hover:border-rt-dark-line hover:bg-rt-dark-raised"}`}>
                <NodeDot type={module.type} />{module.id === "checkout-web" ? "apps/checkout-web" : module.id === "checkout-gateway" ? "api/checkout-gateway" : module.id === "billing-engine" ? "services/billing-engine" : module.id === "ledger-postgres" ? "data/ledger-postgres" : "workers/webhook-worker"}
                {selectedId === module.id ? <span className="ml-auto text-rt-lavender">selected</span> : null}
              </button>
              {module.id === "ledger-postgres" && selectedId === "ledger-postgres" ? <ul className="ml-[6px] mt-1 border-l border-rt-dark-line pl-6 text-rt-dark-muted"><li className="py-1">src/ledger.ts</li><li className="py-1">src/schema.ts</li></ul> : null}
            </li>
          ))}
        </ul>
      </aside>

      <div className="bg-dot-grid relative min-w-0 bg-rt-dark-dim p-4 lg:col-span-5 lg:p-6">
        <div className="font-rt-mono text-xs leading-[18px] text-rt-dark-muted">Execution path<br /><span className="text-rt-lavender">checkout-gateway → billing-engine → ledger-postgres</span></div>
        <div className="mt-2 border-t border-rt-dark-line" />
        <div className="relative mt-4 h-[320px] md:h-[252px]">
          <svg viewBox="0 0 630 310" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 hidden h-full w-full md:block" aria-hidden="true">
            <defs><marker id="solution-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto" markerUnits="userSpaceOnUse"><path d="M 0 0 L 8 4 L 0 8 z" fill="context-stroke" /></marker></defs>
            <path d="M 126 88 C 126 122 126 160 126 194" fill="none" stroke="var(--color-rt-graph-muted)" strokeWidth="1.5" markerEnd="url(#solution-arrow)" />
            <path d="M 198 223 C 216 223 236 223 258 223" fill="none" stroke="var(--color-rt-node-service)" strokeWidth="2.5" markerEnd="url(#solution-arrow)" />
            <path d="M 393 188 C 420 171 436 151 457 140" fill="none" stroke="var(--color-rt-node-service)" strokeWidth="2.5" markerEnd="url(#solution-arrow)" />
            <path d="M 434 247 C 450 255 464 258 477 259" fill="none" stroke="var(--color-rt-graph-muted)" strokeWidth="1.5" markerEnd="url(#solution-arrow)" />
          </svg>
          <GraphNode module={MODULES[0]} className="absolute left-[26%] top-[16%] w-[144px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-rt-dark-line bg-rt-dark-panel px-2 py-2 md:left-[20%] md:top-[20%] md:w-[clamp(120px,31%,144px)]" />
          <GraphNode module={checkoutGateway} number="01" className="absolute left-[26%] top-[70%] w-[120px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-rt-dark-line bg-rt-dark-panel px-2 py-2 md:left-[20%] md:top-[72%] md:w-[clamp(120px,31%,144px)]" />
          <GraphNode module={billingEngine} number="02" selected={selectedId === "billing-engine"} onSelect={() => setSelectedId("billing-engine")} className="absolute left-[74%] top-[70%] w-[144px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-rt-dark-line bg-rt-dark-high px-2 py-2 md:left-[55%] md:top-[72%] md:w-[clamp(144px,35%,176px)]" />
          <GraphNode module={ledger} number="03" selected={selectedId === "ledger-postgres"} onSelect={() => setSelectedId("ledger-postgres")} className="absolute left-[74%] top-[40%] w-[120px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-rt-lavender bg-rt-dark-high px-2 py-2 md:left-[80%] md:top-[34%] md:w-[clamp(120px,26%,144px)]" />
          <GraphNode module={webhookWorker} onSelect={() => setSelectedId("webhook-worker")} className="absolute left-[74%] top-[88%] w-[112px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-rt-dark-line bg-rt-dark-panel px-2 py-2 md:left-[87%] md:top-[90%] md:w-[clamp(112px,26%,144px)]" />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-rt-dark-line pt-2 font-rt-mono text-xs leading-4 text-rt-dark-muted">
          <span>Highlighted: active refund path</span>
          <span className="flex gap-4"><span className="text-rt-node-api">● API</span><span className="text-rt-node-service">● Service</span><span className="text-rt-node-data">● Data</span></span>
        </div>
      </div>

      <aside aria-live="polite" aria-label={`Details for ${selected.name}`} className="min-w-0 border-t border-rt-dark-line bg-rt-dark-panel p-4 lg:col-span-4 lg:border-l lg:border-t-0">
        <p className="font-headline text-base font-semibold leading-6 text-rt-dark-text" aria-live="polite">{selected.id === "ledger-postgres" ? <>Refund ledger entries are written inside <span className="font-rt-mono font-semibold text-rt-lavender">createEntry()</span>.</> : <>Selected module: <span className="font-rt-mono text-rt-lavender">{selected.name}</span>.</>}</p>
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-rt-dark-line pt-4">
          <div className="flex min-w-0 items-center gap-2 font-rt-mono text-sm font-semibold text-rt-dark-text"><NodeDot type={selected.type} />{selected.name}</div>
          <DemoTag tone="indigo">{selected.id === "ledger-postgres" ? "Destination" : "Module"}</DemoTag>
        </div>
        <p className="mt-2 truncate font-rt-mono text-xs text-rt-lavender">{selected.file}</p>
        <h3 className="mt-5 font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">{selected.id === "ledger-postgres" ? "Destination symbol" : "Key symbol"}</h3>
        <p className="mt-2 font-rt-mono text-xs text-rt-dark-muted">{selected.symbol}</p>
        <div className="mt-5 overflow-hidden rounded-md border border-rt-dark-line bg-rt-dark-dim">
          <div className="flex justify-between gap-3 border-b border-rt-dark-line bg-rt-dark-raised px-3 py-1 font-rt-mono text-xs text-rt-dark-muted"><span>{selected.codeFile}</span><span>Source excerpt</span></div>
          <pre className="overflow-x-auto whitespace-pre px-2 py-2 font-rt-mono text-xs leading-[1.625] text-rt-dark-text">{selected.excerpt}</pre>
        </div>
        <div className="mt-4 border-t border-rt-dark-line pt-4">
          <h3 className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Called by</h3>
          <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-rt-dark-line bg-rt-dark-raised px-2 py-1 font-rt-mono text-xs text-rt-dark-muted"><span>{selected.caller}</span><span>{selected.callerSymbol}</span></div>
        </div>
      </aside>
    </div>
  );
}
