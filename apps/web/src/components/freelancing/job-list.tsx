"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, ExternalLink, EyeOff, Star, Trash2 } from "lucide-react";
import Link from "next/link";

import { ClientActive, WatchChip } from "@/components/freelancing/client-watch";
import { ReadDot } from "@/components/freelancing/job-actions";
import { Panel } from "@/components/panel";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { UpworkLink } from "@/components/upwork-browser/open-upwork";
import { request } from "@/lib/api";
import {
  formatBudget,
  humanizeEnum,
  invalidateFreelancing,
  STAGE_LABEL,
  STAGE_TONE,
  timeAgo,
  type JobCard as JobCardData,
  type JobClient,
} from "@/lib/freelancing";
import { cn } from "@/lib/utils";

/**
 * The star. Focus is the first stage of the tracker, so this is where tracking
 * starts. An icon button in a list row; a labelled button on the posting's page.
 */
export function FocusButton({
  job,
  onChange,
  variant = "icon",
}: {
  job: Pick<JobCardData, "id" | "focused_at" | "title">;
  onChange?: (next: JobCardData) => void;
  variant?: "icon" | "pill";
}) {
  const queryClient = useQueryClient();
  const focused = job.focused_at !== null;
  const toggle = useMutation({
    mutationFn: () =>
      request<JobCardData>(`/api/v1/freelancing/jobs/${job.id}/focus`, {
        method: focused ? "DELETE" : "POST",
      }),
    onSuccess: (next) => {
      onChange?.(next);
      invalidateFreelancing(queryClient);
    },
  });
  const press = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    toggle.mutate();
  };
  const label = focused ? `Unfocus ${job.title}` : `Focus ${job.title}`;

  if (variant === "pill") {
    return (
      <Button
        type="button"
        variant="outline"
        aria-pressed={focused}
        aria-label={label}
        disabled={toggle.isPending}
        onClick={press}
      >
        <Star className={cn("text-warning", focused && "fill-current")} />
        {focused ? "Focused" : "Focus"}
      </Button>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-pressed={focused}
          aria-label={label}
          disabled={toggle.isPending}
          onClick={press}
          className={cn(
            "text-muted-foreground size-7",
            focused && "text-warning hover:text-warning",
          )}
        >
          <Star className={cn("size-4", focused && "fill-current")} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{focused ? "Focused - in your tracker" : "Focus this job"}</TooltipContent>
    </Tooltip>
  );
}

/** The facts about a posting as small badges, for the posting's own page. */
export function JobMetaChips({ job }: { job: JobCardData }) {
  const proposals = proposalsText(job);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {job.experience_level && <Badge variant="secondary">{humanizeEnum(job.experience_level)}</Badge>}
      {proposals && <Badge variant="secondary">{proposals} proposals</Badge>}
      {job.freelancers_to_hire != null && job.freelancers_to_hire > 1 && (
        <Badge variant="secondary">Hiring {job.freelancers_to_hire}</Badge>
      )}
    </div>
  );
}

/** Upwork's own wording ("10 to 15") when the capture had it. */
function proposalsText(job: JobCardData): string | null {
  return job.proposals_label ?? (job.total_applicants != null ? String(job.total_applicants) : null);
}

function clientLine(client: JobClient) {
  const parts: string[] = [];
  if (client.country) parts.push(client.country);
  if (client.total_spent_display) parts.push(client.total_spent_display);
  else if (client.total_spent != null) parts.push(`$${Math.round(client.total_spent).toLocaleString()}`);
  // Upwork rates to two places; one would round a 4.95 up to a 5.0 it never earned.
  if (client.feedback != null && client.feedback > 0) parts.push(`${Number(client.feedback.toFixed(2))}★`);
  return parts.join(" · ");
}

/** Each row reads in two lines: title, budget, bids over client, posted, client seen. */
const SECOND_LINE = "text-muted-foreground mt-0.5 text-xs leading-4";

/** Bids and client seen fit beside the open panel only on a wide screen. */
function bidsColumn(compact: boolean) {
  return compact ? "hidden 2xl:table-cell" : "hidden md:table-cell";
}

/** A column head that names both lines its cells hold, the second one lighter. */
function PairHead({ top, bottom, className, title }: { top: string; bottom: string; className?: string; title?: string }) {
  return (
    <TableHead className={cn("h-auto py-1.5 leading-tight", className)} title={title}>
      <span className="block">{top}</span>
      <span className="text-subtle block font-medium">{bottom}</span>
    </TableHead>
  );
}

/** A plain click opens the panel; a modified one keeps the link's own new-tab behaviour. */
function plainClick(event: React.MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function Row({
  job,
  selected,
  compact,
  onOpen,
  onChange,
  onHidden,
  onDelete,
}: {
  job: JobCardData;
  selected: boolean;
  compact: boolean;
  onOpen: (job: JobCardData) => void;
  onChange?: (next: JobCardData) => void;
  onHidden?: (job: JobCardData) => void;
  onDelete?: (job: JobCardData) => void;
}) {
  const queryClient = useQueryClient();
  const hide = useMutation({
    mutationFn: () =>
      request<JobCardData>(`/api/v1/freelancing/jobs/${job.id}/hide`, {
        method: job.hidden_at ? "DELETE" : "POST",
      }),
    onSuccess: (next) => {
      if (next.hidden_at) onHidden?.(next);
      onChange?.(next);
      invalidateFreelancing(queryClient);
    },
  });
  const client = clientLine(job.client);
  const unread = !job.read_at;
  const stop = (event: React.MouseEvent) => event.stopPropagation();

  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      data-job-row={job.id}
      aria-selected={selected}
      onClick={() => onOpen(job)}
      className={cn(
        // Clear of the sticky top bar when scrolled into view.
        "cursor-pointer scroll-mt-14 scroll-mb-16",
        job.focused_at && "bg-accent/40 shadow-[inset_2px_0_0_var(--brand)]",
        selected && "bg-muted shadow-[inset_3px_0_0_var(--foreground)]",
        job.hidden_at && "opacity-55",
      )}
    >
      <TableCell className="w-6 pr-0 pl-1">
        <ReadDot job={job} />
      </TableCell>
      <TableCell className="w-8 px-0">
        <FocusButton job={job} onChange={onChange} />
      </TableCell>
      <TableCell className="w-full max-w-0 min-w-44">
        <div className="flex h-5 items-center gap-2 overflow-hidden">
          <Link
            href={`/freelancing/jobs?job=${job.id}`}
            onClick={(event) => {
              stop(event);
              if (!plainClick(event)) return;
              event.preventDefault();
              onOpen(job);
            }}
            className={cn(
              "min-w-20 shrink-[3] truncate text-[13px] hover:underline",
              unread ? "text-foreground font-semibold" : "text-foreground/75 font-normal",
            )}
            title={job.title}
          >
            {job.title}
          </Link>
          <WatchChip job={job} />
          {job.track_stage && (
            <StatusBadge tone={STAGE_TONE[job.track_stage]} className="shrink-0">
              {STAGE_LABEL[job.track_stage]}
            </StatusBadge>
          )}
          {!compact && job.proposal_count > 0 && (
            <Badge variant="outline" className="shrink-0 max-md:hidden">
              {job.proposal_count} {job.proposal_count === 1 ? "proposal" : "proposals"}
            </Badge>
          )}
          {!compact && (
            <span className="text-muted-foreground hidden min-w-0 flex-1 truncate text-xs xl:inline">
              {[job.experience_level && humanizeEnum(job.experience_level), job.skills.slice(0, 6).join(", ")]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </div>
        <div className={cn(SECOND_LINE, "flex items-center gap-1")}>
          {job.client.payment_verified ? (
            <BadgeCheck className="text-success size-3.5 shrink-0" aria-label="Payment verified" />
          ) : (
            <span className="text-subtle" title={job.client.payment_verified === false ? "Payment unverified" : "Payment status unknown"}>
              ?
            </span>
          )}
          <span className="truncate">{client || "-"}</span>
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap">
        <div className={cn("text-[13px] leading-5", unread ? "font-semibold" : "font-medium")}>{formatBudget(job)}</div>
        <div
          className={SECOND_LINE}
          title={job.published_at ? undefined : "Added to the list; Upwork's posting time was not on the page"}
        >
          {timeAgo(job.published_at ?? job.created_at)}
        </div>
      </TableCell>
      <TableCell className={cn(bidsColumn(compact), "whitespace-nowrap tabular-nums")}>
        <div className="text-foreground/80 text-[13px] leading-5">{proposalsText(job) ?? "-"}</div>
        <div className={SECOND_LINE}>
          <ClientActive job={job} />
        </div>
      </TableCell>
      {!compact && (
        <TableCell className="w-24 pr-1.5 pl-0" onClick={stop}>
          <div className="flex items-center justify-end">
            <RowAction
              label={job.hidden_at ? "Unhide" : "Hide for me"}
              disabled={hide.isPending}
              onClick={() => hide.mutate()}
            >
              <EyeOff className="size-4" />
            </RowAction>
            {onDelete && (
              <RowAction label="Delete for everyone" onClick={() => onDelete(job)} className="hover:text-destructive">
                <Trash2 className="size-4" />
              </RowAction>
            )}
            {job.url && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button asChild size="icon-xs" variant="ghost" className="text-muted-foreground size-7">
                    <UpworkLink href={job.url} aria-label="Open on Upwork">
                      <ExternalLink className="size-4" />
                    </UpworkLink>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Open on Upwork</TooltipContent>
              </Tooltip>
            )}
          </div>
        </TableCell>
      )}
    </TableRow>
  );
}

function RowAction({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className={cn("text-muted-foreground size-7 active:scale-90", className)}
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The shared list and the focused list as one table: a row per posting, each
 * column holding two facts stacked (see SECOND_LINE). Clicking a row opens it
 * in the panel; the dot, star and action buttons are their own targets.
 * `compact` drops the actions (and bids, below 2xl) beside an open panel.
 */
export function JobList({
  jobs,
  selectedId,
  compact = false,
  onOpen,
  onChange,
  onHidden,
  onDelete,
}: {
  jobs: JobCardData[];
  selectedId?: string | null;
  compact?: boolean;
  onOpen: (job: JobCardData) => void;
  onChange?: (next: JobCardData) => void;
  onHidden?: (job: JobCardData) => void;
  onDelete?: (job: JobCardData) => void;
}) {
  return (
    <Panel>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-6" />
            <TableHead className="w-8" />
            <PairHead top="Job" bottom="Client" />
            <PairHead top="Budget" bottom="Posted" />
            <PairHead
              top="Bids"
              bottom="Client seen"
              className={bidsColumn(compact)}
              title="Proposals so far, and when the client was last on the posting"
            />
            {!compact && <TableHead className="w-24" />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobs.map((job) => (
            <Row
              key={job.id}
              job={job}
              selected={job.id === selectedId}
              compact={compact}
              onOpen={onOpen}
              onChange={onChange}
              onHidden={onHidden}
              onDelete={onDelete}
            />
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}
