"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * What sits above a page's live webview (the proxy bar, the job tabs). Its
 * height, with the gap after it (space-y-3), goes into `--above` on its
 * parent, so whatever is sized to the window below it makes room for it, at
 * whatever height it has: an open proxy editor pushes the page down rather
 * than under the window's edge.
 */
export function Above({ className, children }: { className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const page = el?.parentElement;
    if (!el || !page) return;
    const measure = () => page.style.setProperty("--above", `${el.offsetHeight + 12}px`);
    const watching = new ResizeObserver(measure);
    watching.observe(el);
    return () => {
      watching.disconnect();
      page.style.removeProperty("--above");
    };
  }, []);
  return (
    <div ref={box} className={cn("space-y-2", className)}>
      {children}
    </div>
  );
}
