"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** The time now, ticking every second while something on screen counts. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** How long ago `at` was, short: "12s ago", "4m ago", "2h ago". */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** A running search's clock: "1:07". */
export function elapsed(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function initials(name: string): string {
  const words = name.split(/[\s._-]+/).filter((word) => /\p{L}/u.test(word));
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? (words.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

/**
 * One of the side bar's tools: a row until opened, then what it holds. Only
 * one is open at a time, as on the extension's card.
 */
export function ToolRow({
  icon,
  title,
  meta,
  running,
  open,
  onToggle,
  error,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  running?: boolean;
  /** Null when there is nothing to open yet: the row then starts the tool. */
  open: boolean | null;
  onToggle: () => void;
  error?: string | null;
  children?: ReactNode;
}) {
  return (
    <section className="border-b last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open ?? undefined}
        className={cn(
          "group/row hover:bg-muted/50 flex h-10 w-full items-center gap-2.5 px-3 text-left text-[13px] transition-colors",
          open && "bg-muted/40",
        )}
      >
        <span className="text-brand grid size-4 shrink-0 place-items-center [&_svg]:size-4">
          {running ? <Spinner className="size-4" /> : icon}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {meta != null && <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{meta}</span>}
        {open !== null && (
          <ChevronDown
            className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform duration-200", open && "rotate-180")}
          />
        )}
      </button>
      {error && <p className="text-destructive px-3 pb-2 text-xs">{error}</p>}
      {open && children && (
        <div className="animate-in fade-in-0 slide-in-from-top-1 space-y-3 px-3 pt-1 pb-3 duration-200">{children}</div>
      )}
    </section>
  );
}

/** A count that lights up for a moment when it rises. */
export function Stat({ label, value }: { label: string; value: number | null | undefined }) {
  const previous = useRef(value);
  const [rose, setRose] = useState(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (value == null || before == null || value <= before) return;
    setRose(true);
    const timer = setTimeout(() => setRose(false), 1400);
    return () => clearTimeout(timer);
  }, [value]);
  return (
    <div
      className={cn(
        "bg-muted/60 flex flex-col-reverse rounded-md px-1.5 py-1 transition-colors duration-500",
        rose && "bg-brand/15",
      )}
    >
      <dt className="text-muted-foreground truncate text-[10.5px]">{label}</dt>
      <dd
        className={cn(
          "origin-left text-[15px] leading-5 font-semibold tabular-nums transition-transform duration-300",
          rose && "text-brand-ink scale-110",
        )}
      >
        {value ?? "–"}
      </dd>
    </div>
  );
}
