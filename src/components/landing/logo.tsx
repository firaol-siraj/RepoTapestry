import Link from "next/link";

interface RepoTapestryLogoProps {
  href?: string;
  variant?: "dark" | "light";
  size?: "default" | "footer";
  hideWordmarkOnMobile?: boolean;
}

export function RepoTapestryLogo({
  href = "/",
  variant = "dark",
  size = "default",
  hideWordmarkOnMobile = false,
}: RepoTapestryLogoProps) {
  const isLight = variant === "light";
  const focusStyle = isLight
    ? "focus-visible:ring-rt-primary focus-visible:ring-offset-rt-canvas"
    : "focus-visible:ring-rt-node-api focus-visible:ring-offset-rt-dark";
  const tileStyle = isLight
    ? "border-rt-ink bg-rt-ink group-hover:border-rt-primary"
    : "border-rt-dark-line bg-rt-dark-panel group-hover:border-rt-node-api/60";
  const wordmarkStyle = isLight ? "text-rt-ink" : "text-rt-dark-text";
  const tileSize = isLight ? "h-7 w-7 rounded-[5px]" : size === "footer" ? "h-6 w-6 rounded-[5px]" : "h-8 w-8 rounded-lg shadow-sm";
  const itemGap = "gap-2";

  return (
    <Link
      href={href}
      aria-label="RepoTapestry home"
      className={`group inline-flex items-center ${itemGap} rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${focusStyle}`}
    >
      <span className={`flex items-center justify-center border transition-colors duration-[120ms] ease-state-change ${tileSize} ${tileStyle}`}>
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M5.5 6L9 12L12.5 6" stroke="var(--color-rt-node-api)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.85" />
          <circle cx="5.5" cy="5.5" r="2" fill="var(--color-rt-node-api)" />
          <circle cx="12.5" cy="5.5" r="2" fill="var(--color-rt-brand-violet)" />
          <circle cx="9" cy="12.5" r="2" fill="var(--color-rt-brand-teal)" />
        </svg>
      </span>
      <span className={`${size === "footer" ? "text-base" : isLight ? "text-lg" : "text-[15px]"} ${hideWordmarkOnMobile ? "hidden sm:inline" : ""} font-headline font-semibold tracking-[-0.025em] ${wordmarkStyle}`}>
        RepoTapestry
      </span>
    </Link>
  );
}
