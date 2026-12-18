"use client";

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export const PAGE_SIZES = [25, 50, 100] as const;

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

function Range({ page, pageSize, total, busy }: { page: number; pageSize: number; total: number; busy?: boolean }) {
  const first = total ? (page - 1) * pageSize + 1 : 0;
  const last = Math.min(total, page * pageSize);
  return (
    <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs whitespace-nowrap tabular-nums">
      {busy && <Spinner className="size-3" />}
      <span>
        <span className="text-foreground font-medium">
          {first.toLocaleString()}–{last.toLocaleString()}
        </span>{" "}
        of {total.toLocaleString()}
      </span>
    </span>
  );
}

/** The page on screen, as a box: type any page and press Enter to land on it. Escape puts it back. */
function PageBox({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  // What is being typed; `null` shows the page on screen.
  const [draft, setDraft] = useState<string | null>(null);
  const digits = String(pages).length;
  return (
    <label
      title="Type a page and press Enter"
      className="bg-card hover:border-foreground/25 focus-within:border-ring focus-within:ring-ring/30 inline-flex h-6 cursor-text items-center gap-1 rounded-md border px-1.5 text-xs whitespace-nowrap tabular-nums transition-colors focus-within:ring-2"
    >
      <input
        aria-label={`Page, of ${pages}`}
        inputMode="numeric"
        maxLength={digits}
        value={draft ?? String(page)}
        style={{ width: `calc(${digits}ch + 2px)` }}
        className="text-foreground bg-transparent text-right font-medium outline-none"
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value.replace(/\D/g, ""))}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && draft) onPage(Number(draft));
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
      />
      <span className="text-muted-foreground">/ {pages}</span>
    </label>
  );
}

/**
 * Paging for a list. `compact` is the "1–50 of 556 ‹ 1 / 12 ›" for a toolbar;
 * the full pager adds first and last, and how many rows a page holds. Any page
 * is one typed number away.
 */
export function Pager({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
  busy,
  compact,
  className,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  busy?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const pages = pageCount(total, pageSize);
  const go = (to: number) => {
    const next = Math.min(pages, Math.max(1, to));
    if (next !== page) onPage(next);
  };

  const turn = (label: string, to: number, icon: ReactNode) => (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={to === page || to < 1 || to > pages}
      onClick={() => go(to)}
    >
      {icon}
    </Button>
  );

  const controls = pages > 1 && (
    <div className="flex items-center gap-0.5">
      {!compact && turn("First page", 1, <ChevronsLeft />)}
      {turn("Previous page", page - 1, <ChevronLeft />)}
      <PageBox page={page} pages={pages} onPage={go} />
      {turn("Next page", page + 1, <ChevronRight />)}
      {!compact && turn("Last page", pages, <ChevronsRight />)}
    </div>
  );

  if (compact) {
    return (
      <div className={cn("flex items-center gap-1.5", className)}>
        <Range page={page} pageSize={pageSize} total={total} busy={busy} />
        {controls}
      </div>
    );
  }

  return (
    <nav aria-label="Pages" className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", className)}>
      <Range page={page} pageSize={pageSize} total={total} busy={busy} />
      {controls}
      {onPageSize && (
        <label className="text-muted-foreground flex items-center gap-2 text-xs">
          Rows
          <Select value={String(pageSize)} onValueChange={(value) => onPageSize(Number(value))}>
            <SelectTrigger size="sm" className="w-18" aria-label="Rows per page">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAGE_SIZES.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      )}
    </nav>
  );
}
