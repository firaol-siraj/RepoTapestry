"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, GitBranch, Menu, Network, Search, Sparkles, X } from "lucide-react";
import { RepoTapestryLogo } from "@/components/landing/logo";

const PRODUCT_LINKS = [
  { label: "Architecture explorer", description: "See the modules and relationships in your repository.", href: "#solution", icon: Network },
  { label: "AI investigations", description: "Get answers connected to source evidence.", href: "#ai-investigations", icon: Sparkles },
  { label: "Repository analysis", description: "Map files, symbols, and dependencies.", href: "#architecture", icon: Search },
  { label: "Repository evolution", description: "Understand how your architecture changes.", href: "#repository-evolution", icon: GitBranch },
] as const;

const RESOURCE_LINKS = [
  { label: "How it works", href: "#how-it-works" },
  { label: "The problem", href: "#problem" },
  { label: "Get started", href: "#get-started" },
] as const;

type MenuName = "product" | "resources";

export function LandingNavbar() {
  const [openMenu, setOpenMenu] = useState<MenuName | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  const closeMenus = () => {
    setOpenMenu(null);
    setMobileOpen(false);
  };

  const toggleMenu = (menu: MenuName) => {
    setOpenMenu((current) => (current === menu ? null : menu));
  };

  return (
    <header
      className="pointer-events-none fixed inset-x-0 top-4 z-50"
      onKeyDown={(event) => {
        if (event.key === "Escape") closeMenus();
      }}
    >
      <div className="mx-auto w-full max-w-7xl px-6 lg:px-8">
        <div className="landing-navbar-shell pointer-events-auto relative flex h-[68px] items-center justify-between gap-4 rounded-2xl border border-rt-nav-line bg-rt-canvas/85 px-4 backdrop-blur-[12px] lg:px-6">
          <RepoTapestryLogo href="#top" variant="light" />

          <nav aria-label="Primary navigation" className="absolute left-1/2 hidden -translate-x-1/2 items-center gap-6 md:flex">
            <div className="relative">
              <button
                type="button"
                aria-expanded={openMenu === "product"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("product")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-rt-muted transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low/70 hover:text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary ${openMenu === "product" ? "bg-rt-canvas-low/70 text-rt-ink" : ""}`}
              >
                Product
                <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform duration-[120ms] ease-state-change ${openMenu === "product" ? "rotate-180" : ""}`} />
              </button>
              {openMenu === "product" ? (
                <div role="menu" className="absolute left-1/2 top-[calc(100%+24px)] grid w-[620px] max-w-[calc(100vw-32px)] -translate-x-1/2 grid-cols-2 gap-1 rounded-2xl border border-rt-line bg-rt-canvas p-2 shadow-[0_16px_44px_-30px_rgba(27,27,36,0.42)]">
                  {PRODUCT_LINKS.map(({ label, description, href, icon: Icon }) => (
                    <a key={href} role="menuitem" href={href} onClick={closeMenus} className="group flex gap-4 rounded-xl p-4 transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-rt-line/70 bg-rt-canvas-low text-rt-primary"><Icon aria-hidden="true" className="h-4 w-4" /></span>
                      <span className="min-w-0">
                        <span className="block font-title text-base font-semibold leading-6 text-rt-ink">{label}</span>
                        <span className="mt-1 block font-body text-[13px] leading-[18px] text-rt-muted">{description}</span>
                      </span>
                    </a>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="relative">
              <button
                type="button"
                aria-expanded={openMenu === "resources"}
                aria-haspopup="menu"
                onClick={() => toggleMenu("resources")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-rt-muted transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low/70 hover:text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary ${openMenu === "resources" ? "bg-rt-canvas-low/70 text-rt-ink" : ""}`}
              >
                Resources
                <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform duration-[120ms] ease-state-change ${openMenu === "resources" ? "rotate-180" : ""}`} />
              </button>
              {openMenu === "resources" ? (
                <div role="menu" className="absolute left-1/2 top-[52px] w-48 -translate-x-1/2 rounded-2xl border border-rt-line bg-rt-canvas p-1 shadow-[0_16px_44px_-30px_rgba(27,27,36,0.42)]">
                  {RESOURCE_LINKS.map((link) => (
                    <a key={link.href} role="menuitem" href={link.href} onClick={closeMenus} className="block rounded-lg px-4 py-2 font-label text-sm font-medium text-rt-muted transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low hover:text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">{link.label}</a>
                  ))}
                </div>
              ) : null}
            </div>
          </nav>

          <div className="hidden items-center gap-4 md:flex">
            <Link href="/sign-in" className="rounded-md px-2 py-1 font-label text-sm font-medium text-rt-muted transition-colors duration-[120ms] ease-state-change hover:text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">Sign in</Link>
            <Link href="/sign-up" className="inline-flex items-center justify-center rounded-md bg-rt-ink px-4 py-2 font-label text-sm font-medium text-rt-canvas transition-colors duration-[120ms] ease-state-change hover:bg-rt-dark-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary focus-visible:ring-offset-2 focus-visible:ring-offset-rt-canvas">Get started</Link>
          </div>

          <div className="ml-auto flex items-center gap-1 md:hidden">
            <Link href="/sign-up" className="inline-flex items-center justify-center rounded-md bg-rt-ink px-2 py-1 font-label text-[13px] font-medium text-rt-canvas transition-colors duration-[120ms] ease-state-change hover:bg-rt-dark-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">Get started</Link>
            <button
              type="button"
              aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={mobileOpen}
              aria-controls="landing-mobile-navigation"
              onClick={() => setMobileOpen((value) => !value)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-rt-line bg-rt-white text-rt-ink transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary"
            >
              {mobileOpen ? <X aria-hidden="true" className="h-4 w-4" /> : <Menu aria-hidden="true" className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {mobileOpen ? (
          <nav id="landing-mobile-navigation" aria-label="Mobile navigation" className="pointer-events-auto mt-2 rounded-xl border border-rt-line bg-rt-canvas p-4 shadow-[0_16px_44px_-30px_rgba(27,27,36,0.42)] md:hidden">
            <p className="px-3 pb-1 font-label text-xs font-semibold uppercase tracking-[0.1em] text-rt-soft">Product</p>
            {PRODUCT_LINKS.map((link) => <a key={link.href} href={link.href} onClick={closeMenus} className="block rounded-lg px-3 py-2.5 text-sm text-rt-muted transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low hover:text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">{link.label}</a>)}
            <p className="mt-3 border-t border-rt-line px-3 pb-1 pt-3 font-label text-xs font-semibold uppercase tracking-[0.1em] text-rt-soft">Resources</p>
            {RESOURCE_LINKS.map((link) => <a key={link.href} href={link.href} onClick={closeMenus} className="block rounded-lg px-3 py-2.5 text-sm text-rt-muted transition-colors duration-[120ms] ease-state-change hover:bg-rt-canvas-low hover:text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">{link.label}</a>)}
            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-rt-line pt-3">
              <Link href="/sign-in" onClick={closeMenus} className="inline-flex min-h-11 items-center justify-center rounded-md border border-rt-line px-3 text-sm font-medium text-rt-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">Sign in</Link>
              <Link href="/sign-up" onClick={closeMenus} className="inline-flex min-h-11 items-center justify-center rounded-md bg-rt-ink px-3 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rt-primary">Get started</Link>
            </div>
          </nav>
        ) : null}
      </div>
    </header>
  );
}
