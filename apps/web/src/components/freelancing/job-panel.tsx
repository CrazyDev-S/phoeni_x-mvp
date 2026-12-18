"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  EyeOff,
  FileSignature,
  KanbanSquare,
  Mail,
  MailOpen,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { useJobRead } from "@/components/freelancing/job-actions";
import { ClientButton, ClientSection, useClientLookup } from "@/components/freelancing/job-client";
import { JobDetailBody } from "@/components/freelancing/job-detail";
import { FocusButton } from "@/components/freelancing/job-list";
import { JobWriter } from "@/components/freelancing/job-writer";
import {
  PickedCount,
  PortfolioButton,
  PortfolioList,
  usePortfolioSearch,
} from "@/components/freelancing/job-portfolio";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { UpworkLink } from "@/components/upwork-browser/open-upwork";
import { request } from "@/lib/api";
import {
  applyUrl,
  formatBudget,
  invalidateFreelancing,
  patchJob,
  STAGE_LABEL,
  STAGE_TONE,
  timeAgo,
  type JobCard,
  type JobDetail,
  type PortfolioLink,
  type ProposalKind,
} from "@/lib/freelancing";
import { cn } from "@/lib/utils";

// Docked beside the list from this width; an overlay below it.
const DOCK_QUERY = "(min-width: 1280px)";
const WIDTH_KEY = "phoenix.jobs.panel-width";
const MIN_WIDTH = 480;
const MAX_WIDTH = 1100;
// What the sidebar and a readable list keep for themselves beside the panel.
const KEEP_FOR_LIST = 640;

/** Whether the panel docks beside the list (a wide screen) or slides over it. */
export function useDocked(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(DOCK_QUERY);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(DOCK_QUERY).matches,
    () => true,
  );
}

function storedWidth(): number | null {
  try {
    return Number(localStorage.getItem(WIDTH_KEY)) || null;
  } catch {
    return null;
  }
}

/**
 * The panel's width: a bit over half the room by default, or what the person
 * last dragged it to, and never so wide the list beside it cannot be read.
 */
function usePanelWidth() {
  const [viewport, setViewport] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  const [preferred, setPreferred] = useState<number | null>(storedWidth);
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const max = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, viewport - KEEP_FOR_LIST));
  const fallback = Math.min(820, Math.max(560, Math.round((viewport - 200) * 0.55)));
  const width = Math.min(max, Math.max(MIN_WIDTH, preferred ?? fallback));
  const save = (next: number | null) => {
    setPreferred(next);
    try {
      if (next === null) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(Math.round(next)));
    } catch {
      // Storage blocked: the width holds for this visit only.
    }
  };
  return { width, max, save };
}

/** The panel's left edge: drag to resize, double-click for the default, arrow keys by steps. */
function ResizeEdge({ width, max, onResize }: { width: number; max: number; onResize: (next: number | null) => void }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(MIN_WIDTH, next));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the job panel"
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      className="group/edge absolute inset-y-0 left-0 z-10 w-2 cursor-col-resize touch-none outline-none"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(event) => {
        if (drag.current) onResize(clamp(drag.current.width + drag.current.x - event.clientX));
      }}
      onPointerUp={() => {
        drag.current = null;
        document.body.style.userSelect = "";
      }}
      onDoubleClick={() => onResize(null)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onResize(clamp(width + 40));
        else if (event.key === "ArrowRight") onResize(clamp(width - 40));
        else return;
        event.preventDefault();
      }}
    >
      <span className="bg-brand absolute inset-y-3 left-0.5 w-0.5 rounded-full opacity-0 transition-opacity group-hover/edge:opacity-100 group-focus-visible/edge:opacity-100 group-active/edge:opacity-100" />
    </div>
  );
}

function Act({
  label,
  shortcut,
  onClick,
  disabled,
  children,
  href,
  className,
}: {
  label: string;
  shortcut?: string;
  onClick?: () => void;
  disabled?: boolean;
  children: ReactNode;
  href?: string;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {href ? (
          <Button asChild size="icon-sm" variant="ghost" className={cn("text-muted-foreground", className)}>
            <UpworkLink href={href} aria-label={label}>
              {children}
            </UpworkLink>
          </Button>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            className={cn("text-muted-foreground active:scale-90", className)}
          >
            {children}
          </Button>
        )}
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut && <kbd className="bg-background/20 ml-1.5 rounded px-1 font-mono text-[10px]">{shortcut}</kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

/** Keys that belong to a field, a menu or a dialog over the page are never the panel's. */
function typing(target: EventTarget | null): boolean {
  return Boolean(
    (target as HTMLElement | null)?.closest?.(
      'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
    ),
  );
}

/**
 * One posting beside the list. Opening it reads it; J and K walk the list,
 * U flips read, Esc closes. Docked and resizable on a wide screen, over the
 * list on a narrow one.
 */
export function JobPanel({
  jobId,
  card,
  position,
  canPrev,
  canNext,
  onStep,
  onClose,
  onDelete,
}: {
  jobId: string;
  /** The list's row for it, so the panel paints at once while the rest loads. */
  card?: JobCard;
  /** Where it sits in the whole list, 1-based. */
  position?: { index: number; total: number };
  canPrev: boolean;
  canNext: boolean;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
  onDelete: (job: JobCard) => void;
}) {
  const queryClient = useQueryClient();
  const docked = useDocked();
  const { width, max, save } = usePanelWidth();
  // Which form the writer shows: the proposal, or an email to the client.
  const [kind, setKind] = useState<ProposalKind>("proposal");
  const writer = useRef<HTMLElement>(null);
  // The posting whose related portfolio is open; walking to another closes it.
  const [portfolioFor, setPortfolioFor] = useState<string | null>(null);
  // The posting whose client is open; walking to another closes it.
  const [clientFor, setClientFor] = useState<string | null>(null);
  // The portfolio links picked for the next draft, for one posting at a time.
  const [picks, setPicks] = useState<{ jobId: string; links: PortfolioLink[] } | null>(null);
  const picked = picks?.jobId === jobId ? picks.links : [];
  const setRead = useJobRead();

  const detail = useQuery({
    queryKey: ["freelancing", "job", jobId],
    queryFn: () => request<JobDetail>(`/api/v1/freelancing/jobs/${jobId}`),
    placeholderData: card as JobDetail | undefined,
    // A portfolio or client search is running: watch for its answer. Someone's
    // extension is watching the client: keep the numbers live.
    refetchInterval: (query) =>
      query.state.data?.portfolio_search?.running || query.state.data?.client_search?.running
        ? 3_000
        : query.state.data?.watchers?.length
          ? 30_000
          : false,
  });
  const job = detail.data;
  const portfolio = usePortfolioSearch(jobId, job);
  const client = useClientLookup(job);

  const hide = useMutation({
    mutationFn: () => request<JobCard>(`/api/v1/freelancing/jobs/${jobId}/hide`, { method: job?.hidden_at ? "DELETE" : "POST" }),
    onSuccess: (next) => {
      patchJob(queryClient, jobId, next);
      invalidateFreelancing(queryClient);
    },
  });
  const restore = useMutation({
    mutationFn: () => request<JobCard>(`/api/v1/freelancing/jobs/${jobId}/restore`, { method: "POST" }),
    onSuccess: () => invalidateFreelancing(queryClient),
  });

  // Opening a posting reads it - once per opening, so "Mark unread" sticks.
  const panel = useRef<HTMLElement>(null);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!job || opened.current === job.id) return;
    opened.current = job.id;
    if (!job.read_at) setRead(job, true);
  }, [job, setRead]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
    // Out of sight (an Upwork page's tab is shown over the list): its keys are not for it.
    if (!panel.current?.getClientRects().length) return;
    if (event.key === "Escape") onClose();
    else if (event.key === "j" && canNext) onStep(1);
    else if (event.key === "k" && canPrev) onStep(-1);
    else if (event.key === "u" && job) setRead(job, !job.read_at);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  /** To the writer, on `next`; into its first box when nothing is written yet. */
  const draft = (next: ProposalKind) => {
    setKind(next);
    requestAnimationFrame(() => {
      const el = writer.current;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.querySelector<HTMLElement>("[data-writer-start]:not(:disabled)")?.focus({ preventScroll: true });
    });
  };

  const terms = job
    ? ([
        formatBudget(job),
        job.duration_label,
        job.workload,
        job.connects_required != null ? `${job.connects_required} connects` : null,
      ].filter(Boolean) as string[])
    : [];

  return (
    <aside
      ref={panel}
      aria-label="Job detail"
      style={docked ? { width } : undefined}
      className={cn(
        "bg-card flex flex-col overflow-hidden",
        docked
          ? "animate-in fade-in-0 slide-in-from-right-6 sticky top-[calc(3.75rem_+_var(--above,0px))] h-[calc(100svh_-_4.75rem_-_var(--above,0px))] shrink-0 rounded-lg border duration-200"
          : "animate-in slide-in-from-right-10 fixed top-11 right-0 bottom-0 z-40 w-full border-l shadow-2xl duration-200 sm:w-[min(46rem,calc(100vw-2rem))]",
      )}
    >
      {docked && <ResizeEdge width={width} max={max} onResize={save} />}

      <header className="flex h-10 shrink-0 items-center gap-0.5 border-b px-1.5">
        <Act label="Previous job" shortcut="K" disabled={!canPrev} onClick={() => onStep(-1)}>
          <ChevronUp />
        </Act>
        <Act label="Next job" shortcut="J" disabled={!canNext} onClick={() => onStep(1)}>
          <ChevronDown />
        </Act>
        {position && (
          <span className="text-muted-foreground px-1.5 text-xs tabular-nums">
            {position.index.toLocaleString()} of {position.total.toLocaleString()}
          </span>
        )}
        <div className="flex-1" />
        {job && !job.deleted_at && (
          <>
            <Act
              label={job.read_at ? "Mark as unread" : "Mark as read"}
              shortcut="U"
              onClick={() => setRead(job, !job.read_at)}
            >
              {job.read_at ? <Mail /> : <MailOpen />}
            </Act>
            <Act
              label={job.hidden_at ? "Unhide" : "Hide for me"}
              disabled={hide.isPending}
              onClick={() => hide.mutate()}
              className={cn(job.hidden_at && "text-foreground bg-muted")}
            >
              <EyeOff />
            </Act>
            <Act label="Delete for everyone" onClick={() => onDelete(job)} className="hover:text-destructive">
              <Trash2 />
            </Act>
          </>
        )}
        {job?.url && (
          <Act label="Open on Upwork" href={job.url}>
            <ExternalLink />
          </Act>
        )}
        <span className="bg-border mx-1 h-4 w-px" aria-hidden />
        <Act label="Close" shortcut="Esc" onClick={onClose}>
          <X />
        </Act>
      </header>

      {/* Keyed on the posting: each one starts at the top, with a short fade. */}
      <div key={jobId} className="scroll-soft bg-background animate-in fade-in-0 min-h-0 flex-1 overflow-y-auto duration-150">
        {detail.error && !job ? (
          <div className="p-4">
            <ErrorAlert title="Could not load this job">{(detail.error as Error).message}</ErrorAlert>
          </div>
        ) : !job ? (
          <div className="space-y-3 p-4" aria-busy>
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : (
          <>
            {job.deleted_at && (
              <div className="bg-destructive/8 text-foreground flex items-center gap-2 border-b px-4 py-2 text-xs">
                <Trash2 className="text-destructive size-3.5 shrink-0" />
                <span className="flex-1">
                  Deleted from the shared list
                  {job.deleted_by ? ` by ${job.deleted_by.you ? "you" : job.deleted_by.name}` : ""} {timeAgo(job.deleted_at)}.
                  Proposals and tracks on it are kept.
                </span>
                <Button size="xs" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate()}>
                  <RotateCcw />
                  Restore
                </Button>
              </div>
            )}
            <div className="space-y-3 p-4">
              <div className="space-y-1.5">
                <div className="flex items-start gap-2">
                  <h2 className="min-w-0 flex-1 text-[15px] leading-snug font-semibold">{job.title}</h2>
                  {job.track_stage && (
                    <Link href={`/freelancing/tracking?job=${job.id}`} title="Open the track" className="shrink-0">
                      <StatusBadge tone={STAGE_TONE[job.track_stage]}>
                        <KanbanSquare />
                        {STAGE_LABEL[job.track_stage]}
                      </StatusBadge>
                    </Link>
                  )}
                </div>
                <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
                  {terms.map((term, index) => (
                    <span key={term} className={cn(index === 0 && "text-foreground text-[13px] font-semibold")}>
                      {index > 0 && <span className="mr-2">·</span>}
                      {term}
                    </span>
                  ))}
                  <span>
                    {job.published_at ? `· posted ${timeAgo(job.published_at)}` : `· added ${timeAgo(job.created_at)}`}
                    {job.category ? ` · ${job.subcategory ?? job.category}` : ""}
                  </span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <FocusButton job={job} variant="pill" onChange={(next) => patchJob(queryClient, next.id, next)} />
                <Button variant="brand" onClick={() => draft("proposal")}>
                  <FileSignature />
                  Draft proposal
                  <PickedCount count={picked.length} className="bg-brand-foreground/20" />
                </Button>
                <Button variant="outline" onClick={() => draft("email")}>
                  <Mail />
                  Draft email
                  <PickedCount count={picked.length} className="bg-muted text-foreground" />
                </Button>
                <PortfolioButton
                  job={job}
                  search={portfolio}
                  open={portfolioFor === jobId}
                  onOpenChange={(open) => setPortfolioFor(open ? jobId : null)}
                />
                <ClientButton
                  job={job}
                  lookup={client}
                  open={clientFor === jobId}
                  onOpenChange={(open) => setClientFor(open ? jobId : null)}
                />
                <Button asChild variant="outline" className="group/apply">
                  <UpworkLink href={applyUrl(job.upwork_id)}>
                    <Send className="text-brand transition-transform duration-200 group-hover/apply:translate-x-0.5 group-hover/apply:-translate-y-0.5 group-hover/apply:-rotate-6 motion-reduce:transition-none" />
                    Apply on Upwork
                    <ArrowUpRight className="text-muted-foreground" />
                  </UpworkLink>
                </Button>
              </div>
              {portfolioFor === jobId && (
                <PortfolioList
                  job={job}
                  search={portfolio}
                  picked={picked}
                  onPick={(links) => setPicks({ jobId, links })}
                />
              )}
              {clientFor === jobId && <ClientSection job={job} lookup={client} />}
              <JobWriter
                ref={writer}
                job={job}
                kind={kind}
                onKind={setKind}
                references={picked}
                onClearReferences={() => setPicks(null)}
              >
                {(parts) => <JobDetailBody job={job} {...parts} />}
              </JobWriter>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
