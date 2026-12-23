"use client";

import { useState } from "react";
import { NodeDot } from "@/components/landing/landing-primitives";

type Layer = "UI" | "API" | "SERVICE" | "DATA";
type ModuleType = "ui" | "api" | "service" | "data";

interface ArchitectureModule {
  id: string;
  name: string;
  layer: Layer;
  type: ModuleType;
  usedBy: number;
  dependsOn: number;
  relation: string;
  symbols: readonly string[];
}

const MODULES: readonly ArchitectureModule[] = [
  { id: "checkout-web", name: "checkout-web", layer: "UI", type: "ui", usedBy: 0, dependsOn: 2, relation: "", symbols: ["CheckoutPage()", "PaymentForm()"] },
  { id: "checkout-gateway", name: "checkout-gateway", layer: "API", type: "api", usedBy: 1, dependsOn: 3, relation: "Uses billing-engine", symbols: ["createCheckout()", "handleWebhook()"] },
  { id: "graphql-router", name: "graphql-router", layer: "API", type: "api", usedBy: 1, dependsOn: 3, relation: "Uses billing-engine", symbols: ["resolvePayment()", "refundMutation()"] },
  { id: "billing-engine", name: "billing-engine", layer: "SERVICE", type: "service", usedBy: 2, dependsOn: 3, relation: "Selected", symbols: ["createInvoice()", "applyTaxRules()", "reconcileLedger()"] },
  { id: "auth-session", name: "auth-session", layer: "SERVICE", type: "service", usedBy: 2, dependsOn: 1, relation: "", symbols: ["getSession()", "verifyPrincipal()"] },
  { id: "webhook-worker", name: "webhook-worker", layer: "SERVICE", type: "service", usedBy: 1, dependsOn: 2, relation: "Dependency", symbols: ["processMessage()", "retryEvent()"] },
  { id: "ledger-postgres", name: "ledger-postgres", layer: "DATA", type: "data", usedBy: 3, dependsOn: 0, relation: "Dependency", symbols: ["createEntry()", "findByAccount()"] },
  { id: "event-stream", name: "event-stream", layer: "DATA", type: "data", usedBy: 2, dependsOn: 0, relation: "Dependency", symbols: ["publish()", "subscribe()"] },
];

const LAYERS: readonly Layer[] = ["UI", "API", "SERVICE", "DATA"];
const RELATIONSHIPS: Record<string, readonly string[]> = {
  "billing-engine": ["checkout-gateway", "graphql-router", "webhook-worker", "ledger-postgres", "event-stream"],
  "checkout-gateway": ["checkout-web", "billing-engine", "auth-session"],
  "graphql-router": ["checkout-web", "billing-engine"],
  "checkout-web": ["checkout-gateway", "graphql-router"],
  "auth-session": ["checkout-gateway", "billing-engine"],
  "webhook-worker": ["billing-engine", "event-stream"],
  "ledger-postgres": ["billing-engine"],
  "event-stream": ["billing-engine", "webhook-worker"],
};

export function ArchitectureIntelligenceDemo() {
  const [selectedId, setSelectedId] = useState("billing-engine");
  const selected = MODULES.find((module) => module.id === selectedId) ?? MODULES[3];
  const connected = new Set([selectedId, ...(RELATIONSHIPS[selectedId] ?? [])]);

  return (
    <div className="rt-demo-panel overflow-hidden rounded-md border border-rt-dark-line bg-rt-dark text-rt-dark-text">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 border-b border-rt-dark-line bg-rt-dark-raised px-4 py-1 font-rt-mono text-xs leading-4 text-rt-dark-muted lg:px-6">
        <span>acme/checkout-platform <span className="mx-2 text-rt-dark-muted">·</span>System Map</span>
        <span>4 layers · 8 modules</span>
      </div>
      <div className="grid min-w-0 grid-cols-1 md:grid-cols-12">
        <div className="min-w-0 bg-rt-dark-dim p-4 md:col-span-8 lg:col-span-9 lg:p-4">
          <div className="space-y-0">
            {LAYERS.map((layer) => {
              const modules = MODULES.filter((module) => module.layer === layer);
              return (
                <div key={layer} className="grid min-h-[72px] grid-cols-[88px_minmax(0,1fr)] items-center gap-3 border-b border-rt-dark-line py-2 last:border-b-0 sm:grid-cols-[112px_minmax(0,1fr)] md:grid-cols-[120px_minmax(0,1fr)] md:gap-4 lg:grid-cols-[120px_minmax(0,1fr)]">
                  <h3 className="font-rt-mono text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-dark-muted">{layer}</h3>
                  <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {modules.map((module) => {
                      const selectedModule = selectedId === module.id;
                      const related = connected.has(module.id);
                      return (
                        <button key={module.id} type="button" aria-pressed={selectedModule} onClick={() => setSelectedId(module.id)} className={`rt-interactive-card flex min-h-[52px] min-w-0 flex-col justify-center gap-1 rounded-sm border px-2 py-2 text-left font-rt-mono text-xs hover:-translate-y-0.5 hover:border-rt-lavender/70 hover:shadow-[0_8px_18px_-12px_rgba(191,194,255,0.65)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender md:px-3 ${selectedModule ? "border-2 border-rt-lavender bg-rt-dark-high text-rt-dark-text" : related ? "border-rt-dark-line bg-rt-dark-raised text-rt-dark-text" : "border-rt-dark-line bg-rt-dark text-rt-dark-muted opacity-55 hover:opacity-100"}`}>
                          <span className="flex min-w-0 items-center gap-1"><NodeDot type={module.type} /><span className="truncate">{module.name}</span></span>
                          {module.relation ? <span className={`truncate pl-3 text-xs leading-4 ${selectedModule ? "text-rt-lavender" : "text-rt-lavender"}`}>{module.relation}</span> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <aside aria-live="polite" aria-label={`Details for ${selected.name}`} className="min-w-0 border-t border-rt-dark-line bg-rt-dark-panel p-4 md:col-span-4 md:border-l md:border-t-0 lg:p-6">
          <p className="font-rt-mono text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-dark-muted">Module</p>
          <h3 className="mt-2 font-rt-mono text-base font-semibold leading-6 text-rt-dark-text">{selected.name}</h3>
          <div className="mt-4 flex items-center justify-between gap-3 border-b border-rt-dark-line pb-4 font-rt-mono text-xs"><span className="font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Layer</span><span className="text-rt-lavender">{selected.layer === "SERVICE" ? "Service" : selected.layer}</span></div>
          <div className="grid grid-cols-2 gap-4 border-b border-rt-dark-line py-4">
            <div><p className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Used by</p><p className="mt-1 font-rt-mono text-xl leading-7 text-rt-dark-text">{selected.usedBy}</p></div>
            <div><p className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Depends on</p><p className="mt-1 font-rt-mono text-xl leading-7 text-rt-dark-text">{selected.dependsOn}</p></div>
          </div>
          <div className="pt-4">
            <p className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Key symbols</p>
            <ul className="mt-2 space-y-1">
              {selected.symbols.slice(0, 3).map((symbol) => <li key={symbol} className="rounded-sm border border-rt-dark-line bg-rt-dark-raised px-2 py-1 font-rt-mono text-xs text-rt-dark-text">{symbol}</li>)}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
