"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export const PAGE_SIZES = [25, 50, 100] as const;

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/** First, last, and the current page's neighbours; a gap is `null`. Seven slots at most. */
function slots(page: number, pages: number): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  let from = Math.max(2, Math.min(page - 1, pages - 4));
  let to = Math.min(pages - 1, Math.max(page + 1, 5));
  // A gap that would hide a single page shows that page instead.
  if (from === 3) from = 2;
  if (to === pages - 2) to = pages - 1;
  const middle = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return [1, ...(from > 2 ? [null] : []), ...middle, ...(to < pages - 1 ? [null] : []), pages];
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

/**
 * Paging for a list. `compact` is the "1–50 of 556 ‹ ›" for a toolbar; the
 * full pager adds the page numbers and how many rows a page holds.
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
  const step = (to: number) => onPage(Math.min(pages, Math.max(1, to)));

  const arrows = (side: "prev" | "next") => (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={side === "prev" ? "Previous page" : "Next page"}
      disabled={side === "prev" ? page <= 1 : page >= pages}
      onClick={() => step(side === "prev" ? page - 1 : page + 1)}
    >
      {side === "prev" ? <ChevronLeft /> : <ChevronRight />}
    </Button>
  );

  if (compact) {
    return (
      <div className={cn("flex items-center gap-0.5", className)}>
        <Range page={page} pageSize={pageSize} total={total} busy={busy} />
        {pages > 1 && (
          <>
            <span className="w-1" />
            {arrows("prev")}
            {arrows("next")}
          </>
        )}
      </div>
    );
  }

  return (
    <nav aria-label="Pages" className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", className)}>
      <Range page={page} pageSize={pageSize} total={total} busy={busy} />

      {pages > 1 && (
        <div className="flex items-center gap-0.5">
          {arrows("prev")}
          {slots(page, pages).map((n, index) =>
            n === null ? (
              <span key={`gap-${index}`} className="text-muted-foreground w-5 text-center text-xs" aria-hidden>
                …
              </span>
            ) : (
              <button
                key={n}
                type="button"
                aria-label={`Page ${n}`}
                aria-current={n === page ? "page" : undefined}
                onClick={() => step(n)}
                className={cn(
                  "focus-visible:ring-ring h-7 min-w-7 rounded-md px-1.5 text-xs font-medium tabular-nums transition-all duration-150 outline-none focus-visible:ring-2 active:scale-90",
                  n === page
                    ? "bg-foreground text-background shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {n.toLocaleString()}
              </button>
            ),
          )}
          {arrows("next")}
        </div>
      )}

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
