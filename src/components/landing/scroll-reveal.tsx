"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function DemoScrollReveal({
  children,
  className = "",
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  const elementRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion || !("IntersectionObserver" in window)) {
      element.classList.add("rt-scroll-revealed");
      return;
    }

    const alreadyVisible = element.getBoundingClientRect().top < window.innerHeight * 0.9;
    if (alreadyVisible) {
      element.classList.add("rt-scroll-revealed");
    } else {
      element.classList.add("rt-scroll-pending");
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          element.classList.remove("rt-scroll-pending");
          element.classList.add("rt-scroll-revealed");
          observer.unobserve(element);
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -8% 0px" },
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={elementRef}
      className={`rt-scroll-reveal ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}
