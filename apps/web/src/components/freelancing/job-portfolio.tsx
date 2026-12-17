"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronUp, ExternalLink, FolderSearch, Globe, RotateCw, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { CopyButton } from "@/components/freelancing/profile-writing";
import { Panel, PanelHead } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { request } from "@/lib/api";
import { timeAgo, type JobDetail, type PortfolioLink } from "@/lib/freelancing";
import { cn } from "@/lib/utils";

export type PortfolioSearch = ReturnType<typeof usePortfolioSearch>;

/**
 * The web search for a posting's related portfolio. It runs on the server's
 * worker and the posting says so (`portfolio_search`), so walking away and
 * back, reloading, or a teammate starting it all show the same search; the
 * panel polls the posting while it runs.
 */
export function usePortfolioSearch(jobId: string, job: JobDetail | undefined) {
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: () => request<JobDetail>(`/api/v1/freelancing/jobs/${jobId}/portfolio`, { method: "POST" }),
    onSuccess: (next) => queryClient.setQueryData(["freelancing", "job", next.id], next),
  });
  const search = job?.portfolio_search ?? null;
  const running = Boolean(search?.running);
  return {
    find: () => start.mutate(),
    finding: start.isPending || running,
    error: running ? null : (start.error?.message ?? search?.error ?? null),
    since: search ? Date.parse(search.started_at) : start.submittedAt,
    /** A teammate's search, when it is theirs. */
    by: running && search?.by && !search.by.you ? search.by.name : null,
  };
}

/** Seconds since `since`, ticking while `running`, as m:ss. */
function useElapsed(since: number, running: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Where a link goes, short: the store for an app listing, else host and path. */
function where(url: string): { label: string; store: boolean } {
  try {
    const { hostname, pathname } = new URL(url);
    if (hostname === "apps.apple.com") return { label: "App Store", store: true };
    if (hostname === "play.google.com") return { label: "Google Play", store: true };
    return { label: hostname.replace(/^www\./, "") + pathname.replace(/\/$/, ""), store: false };
  } catch {
    return { label: url, store: false };
  }
}

/** On a draft button: how many picked portfolio links the draft will use. */
export function PickedCount({ count, className }: { count: number; className?: string }) {
  if (!count) return null;
  return (
    <span
      title={`Uses ${count} picked portfolio link${count === 1 ? "" : "s"}`}
      className={cn("animate-in zoom-in-50 rounded px-1 text-[11px] font-semibold tabular-nums duration-150", className)}
    >
      {count}
    </span>
  );
}

/** The action-row button: opens the list, and starts the search when there is none yet. */
export function PortfolioButton({
  job,
  search,
  open,
  onOpenChange,
}: {
  job: JobDetail;
  search: PortfolioSearch;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const count = job.portfolio?.links.length;
  return (
    <Button
      variant="outline"
      aria-pressed={open}
      className={cn(open && "bg-muted")}
      onClick={() => {
        if (open) return onOpenChange(false);
        onOpenChange(true);
        // Strictly null: the row the panel paints first has no such field yet.
        if (job.portfolio === null && !search.finding) search.find();
      }}
    >
      {search.finding ? <Spinner /> : <FolderSearch />}
      Related portfolio
      {count != null && <span className="text-muted-foreground text-[11px] font-semibold tabular-nums">{count}</span>}
    </Button>
  );
}

/**
 * Live products that match the posting, best first: open one, copy one or all,
 * and pick the ones the next proposal or email cites as references.
 */
export function PortfolioList({
  job,
  search,
  picked,
  onPick,
  className,
  onClose,
}: {
  job: JobDetail;
  search: PortfolioSearch;
  picked: PortfolioLink[];
  onPick: (next: PortfolioLink[]) => void;
  className?: string;
  /** Given where the list folds away, as in the Upwork browser's side bar. */
  onClose?: () => void;
}) {
  const portfolio = job.portfolio;
  const elapsed = useElapsed(search.since, search.finding);
  const links = portfolio?.links ?? [];
  const finder = portfolio?.found_by ? (portfolio.found_by.you ? "you" : portfolio.found_by.name) : null;
  const isPicked = (link: PortfolioLink) => picked.some((p) => p.url === link.url);
  // Kept in the list's order, so the letter cites them best first.
  const toggle = (link: PortfolioLink) =>
    onPick(links.filter((l) => (l.url === link.url ? !isPicked(l) : isPicked(l))));

  return (
    <Panel className={cn("animate-in fade-in-0 slide-in-from-top-1 duration-200", className)}>
      <PanelHead title="Related portfolio" count={links.length || undefined} className="flex-wrap">
        {picked.length > 0 && (
          <span className="text-brand flex items-center gap-1 text-[11px] font-semibold">
            {picked.length} picked for your draft
            <button
              type="button"
              onClick={() => onPick([])}
              className="text-muted-foreground hover:text-foreground font-medium underline-offset-2 hover:underline"
            >
              Clear
            </button>
          </span>
        )}
        {portfolio && (
          <Button
            size="xs"
            variant="ghost"
            disabled={search.finding}
            onClick={() => {
              onPick([]);
              search.find();
            }}
          >
            <RotateCw className={cn(search.finding && "animate-spin")} />
            {search.finding ? elapsed : "Find again"}
          </Button>
        )}
        {links.length > 0 && <CopyButton text={links.map((l) => l.url).join("\n")} label="Copy all" />}
        {onClose && (
          <Button size="icon-xs" variant="ghost" onClick={onClose} aria-label="Fold away" title="Fold away" className="text-muted-foreground">
            <ChevronUp />
          </Button>
        )}
      </PanelHead>

      {search.error && (
        <div className="p-3">
          <ErrorAlert title="Could not find a related portfolio">{search.error}</ErrorAlert>
        </div>
      )}

      {links.length > 0 ? (
        <>
          <ol className={cn("divide-y transition-opacity", search.finding && "opacity-50")}>
            {links.map((link, index) => {
              const place = where(link.url);
              const Icon = place.store ? Smartphone : Globe;
              const on = isPicked(link);
              return (
                <li
                  key={link.url}
                  className={cn(
                    "group/row animate-in fade-in-0 slide-in-from-left-1 flex items-center gap-2.5 px-3 py-1.5 transition-colors duration-300",
                    on ? "bg-brand/6" : "hover:bg-muted/50",
                  )}
                  style={{ animationDelay: `${index * 30}ms`, animationFillMode: "both" }}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                    <Checkbox
                      checked={on}
                      onCheckedChange={() => toggle(link)}
                      aria-label={`Use ${link.name} in your draft`}
                      className="transition-transform active:scale-90"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{link.name}</span>
                      <span className="text-muted-foreground flex items-center gap-1 text-[11px]">
                        <Icon className="size-3 shrink-0" />
                        <span className="truncate">{place.label}</span>
                      </span>
                    </span>
                  </label>
                  <span className="flex items-center opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
                    <CopyButton text={link.url} />
                    <Button asChild size="icon-xs" variant="ghost" className="text-muted-foreground">
                      <a href={link.url} target="_blank" rel="noreferrer" aria-label={`Open ${link.name}`}>
                        <ExternalLink />
                      </a>
                    </Button>
                  </span>
                </li>
              );
            })}
          </ol>
          {portfolio && (
            <p className="text-muted-foreground border-t px-3 py-1.5 text-[11px]">
              <span className="text-foreground font-medium first-letter:uppercase">
                {portfolio.match || (portfolio.kind === "mobile" ? "Mobile apps" : "Websites")}
              </span>
              {" · each opened and loading"}
              {finder ? ` · found by ${finder}` : ""} {timeAgo(portfolio.found_at)}
            </p>
          )}
        </>
      ) : search.finding ? (
        <div className="space-y-1.5 p-3" aria-busy>
          <p className="text-muted-foreground flex items-center gap-2 pb-1 text-xs">
            <Spinner className="size-3.5" />
            {search.by ? `${search.by} is searching the web` : "Searching the web and opening each link"}
            <span className="ml-auto tabular-nums">{elapsed}</span>
          </p>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-full" style={{ opacity: 1 - i * 0.14 }} />
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-3 p-3">
          <p className="text-muted-foreground flex-1 text-xs">
            Fifteen live products that match this posting, found on the web.
          </p>
          <Button size="xs" variant="outline" onClick={search.find}>
            <FolderSearch />
            {search.error ? "Try again" : "Find"}
          </Button>
        </div>
      )}
    </Panel>
  );
}
