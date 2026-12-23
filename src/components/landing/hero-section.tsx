"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, CirclePlay, GitBranch, GitFork } from "lucide-react";
import { DemoTag, LANDING_WIDTH, NodeDot } from "@/components/landing/landing-primitives";
import { DemoScrollReveal } from "@/components/landing/scroll-reveal";

type ModuleType = "ui" | "api" | "service" | "data";
type ViewName = "Architecture Graph" | "Call Paths" | "Dependencies";

interface ModuleNode {
  id: string;
  label: string;
  type: ModuleType;
  count: string;
  path: string;
  x: number;
  y: number;
  symbols: readonly string[];
}

interface GraphEdge {
  from: string;
  to: string;
}

const MODULES: readonly ModuleNode[] = [
  { id: "checkout-web", label: "checkout-web", type: "ui", count: "2 out", path: "apps/checkout-web/src/checkout.tsx", x: 155, y: 105, symbols: ["startCheckout()", "submitPayment()", "handleReturn()"] },
  { id: "checkout-gateway", label: "checkout-gateway", type: "api", count: "3 deps", path: "api/checkout-gateway/src/checkout.ts", x: 430, y: 155, symbols: ["createCheckout()", "reconcileFailure()", "handleWebhook()"] },
  { id: "graphql-router", label: "graphql-router", type: "api", count: "3 deps", path: "api/graphql-router/src/resolvers.ts", x: 430, y: 345, symbols: ["resolvePayment()", "refundMutation()", "getLedger()"] },
  { id: "auth-session", label: "auth-session", type: "service", count: "2 in", path: "services/auth-session/src/session.ts", x: 420, y: 265, symbols: ["getSession()", "verifyPrincipal()", "authorize()"] },
  { id: "billing-engine", label: "billing-engine", type: "service", count: "2 in · 3 out", path: "services/billing-engine/src/refund.ts", x: 760, y: 235, symbols: ["createInvoice()", "reconcileLedger()", "applyTaxRules()"] },
  { id: "webhook-worker", label: "webhook-worker", type: "service", count: "1 in", path: "workers/webhook-worker/src/consumer.ts", x: 750, y: 105, symbols: ["processMessage()", "retryEvent()", "publishResult()"] },
  { id: "event-stream", label: "event-stream", type: "data", count: "1 in", path: "data/event-stream/src/topics.ts", x: 810, y: 425, symbols: ["publish()", "subscribe()", "acknowledge()"] },
  { id: "ledger-postgres", label: "ledger-postgres", type: "data", count: "1 in", path: "data/ledger-postgres/src/ledger.ts", x: 530, y: 425, symbols: ["createEntry()", "findByAccount()", "listTransactions()"] },
];

const EDGES: readonly GraphEdge[] = [
  { from: "checkout-web", to: "checkout-gateway" },
  { from: "checkout-web", to: "graphql-router" },
  { from: "checkout-gateway", to: "auth-session" },
  { from: "checkout-gateway", to: "billing-engine" },
  { from: "graphql-router", to: "billing-engine" },
  { from: "billing-engine", to: "webhook-worker" },
  { from: "billing-engine", to: "event-stream" },
  { from: "billing-engine", to: "ledger-postgres" },
];

const VIEWS: readonly ViewName[] = ["Architecture Graph", "Call Paths", "Dependencies"];
const NODE_HALF_WIDTH = 110;
const NODE_HALF_HEIGHT = 30;

function edgePath(from: ModuleNode, to: ModuleNode) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const fromHalfWidth = from.id === "billing-engine" ? 136 : NODE_HALF_WIDTH;
  const toHalfWidth = to.id === "billing-engine" ? 136 : NODE_HALF_WIDTH;
  const startScale = 1 / Math.max(Math.abs(dx) / fromHalfWidth, Math.abs(dy) / NODE_HALF_HEIGHT);
  const endScale = 1 / Math.max(Math.abs(dx) / toHalfWidth, Math.abs(dy) / NODE_HALF_HEIGHT);
  const startX = from.x + dx * startScale;
  const startY = from.y + dy * startScale;
  const endX = to.x - dx * endScale;
  const endY = to.y - dy * endScale;
  const control = Math.max(28, Math.abs(dx) * 0.34);
  const direction = Math.sign(dx || 1);
  return `M ${startX} ${startY} C ${startX + control * direction} ${startY}, ${endX - control * direction} ${endY}, ${endX} ${endY}`;
}

function ModuleButton({
  module,
  selected,
  onSelect,
  compact = false,
}: {
  module: ModuleNode;
  selected: boolean;
  onSelect: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`rt-interactive-card flex min-w-0 items-center gap-2 border text-left font-rt-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender ${compact ? "shrink-0 rounded-md px-2 py-1.5" : "w-full rounded-md px-2 py-1"} ${selected ? "border-rt-dark-line bg-rt-dark-high text-rt-dark-text" : "border-transparent text-rt-dark-muted hover:border-rt-dark-line hover:bg-rt-dark-raised"}`}
    >
      <NodeDot type={module.type} />
      <span className="min-w-0 flex-1 truncate">{module.label}</span>
    </button>
  );
}

const INSIGHTS: Record<string, { question: string; answer: string }> = {
  "checkout-web": { question: "Where does checkout begin?", answer: "startCheckout() sends payment details to checkout-gateway before billing begins." },
  "checkout-gateway": { question: "Where are payment webhooks handled?", answer: "handleWebhook() validates each event and forwards payment changes to billing-engine." },
  "graphql-router": { question: "How does GraphQL reach billing?", answer: "Payment resolvers call billing-engine for checkout, refund, and ledger operations." },
  "auth-session": { question: "Where are requests authorized?", answer: "checkout-gateway checks the principal through auth-session before billing operations." },
  "billing-engine": { question: "Where does createInvoice() persist state?", answer: "Writes transaction rows to ledger-postgres via LedgerRepository.commit(), then publishes invoice.finalized to event-stream." },
  "webhook-worker": { question: "Which service consumes billing events?", answer: "processMessage() reads the event stream and retries failed downstream work." },
  "event-stream": { question: "Which events are published here?", answer: "Billing and webhook workers publish transaction events for downstream consumers." },
  "ledger-postgres": { question: "Where are refund entries stored?", answer: "createEntry() writes the negative ledger delta to the ledger_entries table." },
};

function Inspector({ module, incoming, outgoing }: { module: ModuleNode; incoming: number; outgoing: number }) {
  const insight = INSIGHTS[module.id];
  return (
    <aside aria-label={`Details for ${module.label}`} className="flex min-w-0 flex-col justify-between bg-rt-dark-panel p-4 md:col-span-5 md:min-h-full md:border-l md:border-rt-dark-line lg:col-auto">
      <div>
      <div className="flex items-center justify-between gap-3">
        <h2 className="truncate font-rt-mono text-[16px] font-semibold text-rt-dark-text">{module.label}</h2>
        <DemoTag>{incoming + outgoing} edges</DemoTag>
      </div>
      <p className="mt-2 truncate font-rt-mono text-[13px] text-rt-dark-muted" title={module.path}>{module.path}</p>
      <div className="mt-4 grid grid-cols-3 gap-1">
        {[["In", incoming], ["Out", outgoing], ["LOC", module.id === "billing-engine" ? "1,420" : "680"]].map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-md border border-rt-dark-line p-2">
            <p className="font-rt-mono text-xs text-rt-dark-muted">{label}</p>
            <p className="mt-1 truncate font-rt-mono text-base font-semibold text-rt-dark-text">{value}</p>
          </div>
        ))}
      </div>
      <div className="mt-4">
        <h3 className="font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Key symbols</h3>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {module.symbols.map((symbol) => <li key={symbol} className="rounded-sm border border-rt-dark-line px-2 py-1 font-rt-mono text-xs text-rt-dark-text">{symbol}</li>)}
        </ul>
      </div>
      </div>
      <div className="mt-4 border-t border-rt-dark-line pt-4">
        <div className="rounded-md border border-rt-dark-line bg-rt-dark-dim p-3">
          <div className="flex items-center justify-between gap-2 font-rt-mono text-xs font-semibold uppercase tracking-[0.08em] text-rt-lavender">
            <span>✦ AI investigation</span><span className="shrink-0 font-normal normal-case tracking-normal text-rt-dark-muted">AST-grounded</span>
          </div>
          <p className="mt-3 font-body text-xs font-semibold leading-[18px] text-rt-dark-text">{insight.question}</p>
          <p className="mt-1 font-body text-xs leading-[18px] text-rt-dark-muted">{insight.answer}</p>
        </div>
      </div>
    </aside>
  );
}

export function HeroSection() {
  const [selectedId, setSelectedId] = useState("billing-engine");
  const [activeView, setActiveView] = useState<ViewName>("Architecture Graph");
  const selected = MODULES.find((module) => module.id === selectedId) ?? MODULES[0];
  const connected = new Set<string>([selectedId]);
  for (const edge of EDGES) {
    if (edge.from === selectedId) connected.add(edge.to);
    if (edge.to === selectedId) connected.add(edge.from);
  }
  const incoming = EDGES.filter((edge) => edge.to === selectedId).length;
  const outgoing = EDGES.filter((edge) => edge.from === selectedId).length;

  return (
    <>
      <div aria-hidden="true" className="h-[84px]" />
      <section id="top" className="bg-rt-canvas">
      <div className={`${LANDING_WIDTH} pb-12 pt-8 lg:pb-16 lg:pt-12`}>
        <div className="grid grid-cols-1 items-end gap-6 lg:grid-cols-12 lg:gap-8">
          <div className="lg:col-span-8">
            <p className="font-label text-xs font-semibold uppercase leading-4 tracking-[0.1em] text-rt-primary">Code intelligence platform</p>
            <h1 className="mt-4 font-headline text-[32px] font-bold leading-[38px] tracking-[-0.75px] text-rt-ink md:text-[56px] md:leading-[62px] md:tracking-[-1.4px]">
              <span className="block">Understand your codebase.</span><span className="block">See how everything connects.</span>
            </h1>
          </div>
          <div className="flex flex-col gap-4 pb-1 lg:col-span-4">
            <p className="max-w-[440px] font-body text-[15px] leading-[22px] text-rt-muted">
              Explore software architecture, uncover dependencies, and investigate unfamiliar repositories with AI-powered code intelligence.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link href="/sign-up" className="inline-flex items-center justify-center gap-2 rounded-md bg-rt-primary px-4 py-2 font-label text-sm font-medium text-white transition-colors duration-[120ms] ease-state-change hover:bg-rt-indigo focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary focus-visible:ring-offset-2 focus-visible:ring-offset-rt-canvas">
                Explore RepoTapestry <ArrowRight aria-hidden="true" className="h-[15px] w-[15px]" />
              </Link>
              <a href="#how-it-works" className="inline-flex items-center justify-center gap-2 rounded-md border border-rt-line bg-rt-white px-4 py-2 font-label text-sm font-medium text-rt-ink transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">
                <CirclePlay aria-hidden="true" className="h-[15px] w-[15px] text-rt-muted" />
                See how it works
              </a>
            </div>
          </div>
        </div>

        <DemoScrollReveal className="mt-8" delay={80}>
        <div className="rt-demo-panel landing-product-window overflow-hidden rounded-2xl border border-rt-dark-line bg-rt-dark text-rt-dark-text">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-rt-dark-line bg-rt-dark-panel px-4 py-2 lg:flex-nowrap">
            <div className="flex min-w-0 flex-wrap items-center gap-2 font-rt-mono text-xs font-medium text-rt-dark-muted">
              <span className="inline-flex items-center gap-1 rounded-md bg-rt-dark-raised px-2 py-1"><GitFork aria-hidden="true" className="h-3 w-3 text-rt-lavender" />acme/checkout-platform</span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-rt-dark-raised px-2 py-1"><GitBranch aria-hidden="true" className="h-3 w-3" />main · a4f9c21</span>
            </div>
            <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-rt-dark-line bg-rt-dark-dim p-1" role="tablist" aria-label="Architecture visualization mode">
              {VIEWS.map((view) => (
                <button key={view} type="button" role="tab" aria-selected={activeView === view} onClick={() => setActiveView(view)} className={`shrink-0 rounded-sm px-2 py-1 font-label text-xs font-medium leading-4 transition-colors duration-[120ms] ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender ${activeView === view ? "bg-rt-dark-high text-rt-dark-text" : "text-rt-dark-muted hover:text-rt-dark-text"}`}>
                  {view}
                </button>
              ))}
            </div>
            <div className="inline-flex shrink-0 items-center gap-2 font-rt-mono text-xs tabular-nums text-rt-dark-muted"><span className="h-2 w-2 rounded-full bg-rt-success" />412 files · 1,840 symbols</div>
          </div>

          <div className="grid min-w-0 grid-cols-1 md:min-h-[514px] md:grid-cols-12 lg:grid-cols-[minmax(160px,2fr)_minmax(0,7fr)_minmax(220px,3fr)]">
            <aside aria-label="Repository modules" className="hidden min-h-full flex-col justify-between border-b border-rt-dark-line bg-rt-dark-panel p-4 lg:flex lg:border-b-0 lg:border-r">
              <div>
                <div className="flex items-center justify-between px-2 py-2 font-rt-mono text-xs font-medium uppercase tracking-[0.1em] text-rt-dark-muted"><span>Modules</span><span>8</span></div>
                <div className="mt-1 space-y-1">
                  {MODULES.map((module) => <ModuleButton key={module.id} module={module} selected={selectedId === module.id} onSelect={() => setSelectedId(module.id)} />)}
                </div>
              </div>
              <div className="mt-4 border-t border-rt-dark-line pt-4">
                <p className="px-2 font-rt-mono text-xs font-semibold uppercase tracking-[0.1em] text-rt-dark-muted">Node types</p>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 px-2 font-body text-xs text-rt-dark-muted">
                  {([["ui", "UI"], ["api", "API"], ["service", "Service"], ["data", "Data"]] as const).map(([type, label]) => <span key={type} className="inline-flex items-center gap-1.5"><NodeDot type={type} />{label}</span>)}
                </div>
              </div>
            </aside>

            <div className="min-w-0 md:col-span-7 lg:col-auto">
              <div className="hidden border-b border-rt-dark-line px-4 py-3 md:block lg:hidden">
                <p className="mb-2 font-rt-mono text-xs font-medium uppercase tracking-[0.1em] text-rt-dark-muted">Modules</p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {MODULES.map((module) => <ModuleButton key={module.id} compact module={module} selected={selectedId === module.id} onSelect={() => setSelectedId(module.id)} />)}
                </div>
              </div>

              <div className="bg-dot-grid relative hidden h-[514px] overflow-hidden bg-rt-dark-dim md:block">
                <svg viewBox="0 0 1000 560" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
                  <defs><marker id="rt-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto" markerUnits="userSpaceOnUse"><path d="M 0 0 L 8 4 L 0 8 z" fill="context-stroke" /></marker></defs>
                  {EDGES.map((edge) => {
                    const from = MODULES.find((module) => module.id === edge.from);
                    const to = MODULES.find((module) => module.id === edge.to);
                    if (!from || !to) return null;
                    const active = edge.from === selectedId || edge.to === selectedId;
                    const highlighted = activeView === "Architecture Graph" || active;
                    return <path key={`${edge.from}-${edge.to}`} d={edgePath(from, to)} fill="none" stroke={active ? "var(--color-rt-node-service)" : "var(--color-rt-graph-muted)"} strokeWidth={active ? 2.5 : 1.5} strokeOpacity={highlighted ? (active ? 0.95 : 0.34) : 0.04} markerEnd="url(#rt-arrow)" />;
                  })}
                </svg>
                {MODULES.map((module) => {
                  const active = connected.has(module.id);
                  const selected = selectedId === module.id;
                  return (
                    <button key={module.id} type="button" aria-pressed={selected} onClick={() => setSelectedId(module.id)} style={{ left: `${module.x / 10}%`, top: `${module.y / 5.6}%` }} className={`rt-interactive-card absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-xl border px-2.5 py-2 text-left hover:z-20 hover:scale-[1.035] hover:shadow-[0_12px_28px_-14px_rgba(191,194,255,0.55)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-lavender ${selected ? "landing-selected-node w-[clamp(144px,27%,176px)] border-2 border-rt-lavender bg-rt-dark-high" : `w-[clamp(112px,22%,144px)] ${active ? "border-rt-dark-line bg-rt-dark-raised hover:border-rt-lavender/70" : "border-rt-dark-line bg-rt-dark-panel/95 opacity-55 hover:opacity-100"}`}`}>
                      <span className="flex items-center justify-between gap-1 font-rt-mono text-xs leading-4 text-rt-dark-muted"><span className="inline-flex items-center gap-1"><NodeDot type={module.type} />{module.type === "ui" ? "UI" : module.type.toUpperCase()}</span><span className="normal-case">{module.count}</span></span>
                      <span className="mt-1 block truncate font-rt-mono text-xs leading-[18px] text-rt-dark-text">{module.label}</span>
                    </button>
                  );
                })}
                <div className="absolute inset-x-4 bottom-0 flex h-9 items-center justify-between gap-3 border-t border-rt-dark-line/70 bg-rt-dark-dim/95 font-rt-mono text-xs text-rt-dark-muted lg:inset-x-6">
                  <span>{activeView === "Architecture Graph" ? "Select any module node to inspect dependencies and call paths" : activeView === "Call Paths" ? `Execution paths through ${selected.label}` : `Direct dependencies of ${selected.label}`}</span>
                  <span className="shrink-0">Depth: 2 hops</span>
                </div>
              </div>

              <div className="bg-rt-dark-panel p-4 md:hidden">
                <p className="font-rt-mono text-xs font-medium uppercase tracking-[0.1em] text-rt-dark-muted">Connected modules</p>
                <div className="mt-3 space-y-2">
                  {MODULES.map((module) => <ModuleButton key={module.id} module={module} selected={selectedId === module.id} onSelect={() => setSelectedId(module.id)} />)}
                </div>
              </div>
            </div>

            <Inspector module={selected} incoming={incoming} outgoing={outgoing} />
          </div>
        </div>
        </DemoScrollReveal>
      </div>
      </section>
    </>
  );
}
