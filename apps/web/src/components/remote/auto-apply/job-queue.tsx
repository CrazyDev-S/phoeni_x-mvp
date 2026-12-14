"use client";

import { Check, CircleDashed, Hand, Minus, TriangleAlert } from "lucide-react";

import { Spinner } from "@/components/ui/spinner";
import type { ApplyJob, ApplyStatus } from "@/lib/auto-apply";
import { cn } from "@/lib/utils";

const MARK: Record<ApplyStatus, { Icon: React.ComponentType<{ className?: string }>; tone: string; label: string }> = {
  running: { Icon: Spinner, tone: "text-brand-ink", label: "Applying" },
  waiting: { Icon: Hand, tone: "text-warning", label: "Needs you" },
  queued: { Icon: CircleDashed, tone: "text-muted-foreground", label: "Queued" },
  applied: { Icon: Check, tone: "text-success", label: "Applied" },
  skipped: { Icon: Minus, tone: "text-muted-foreground", label: "Skipped" },
  failed: { Icon: TriangleAlert, tone: "text-destructive", label: "Failed" },
};

/** Two lines a job: what it is, and where it stands. */
export function JobQueue({
  jobs,
  selected,
  onSelect,
}: {
  jobs: ApplyJob[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ul className="divide-y">
      {jobs.map((job) => {
        const { Icon, tone, label } = MARK[job.status];
        return (
          <li key={job.id}>
            <button
              type="button"
              aria-current={job.id === selected}
              onClick={() => onSelect(job.id)}
              className={cn(
                "hover:bg-muted/60 focus-visible:ring-ring/40 flex h-11 w-full items-center gap-2.5 px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
                job.id === selected && "bg-brand-soft/60 hover:bg-brand-soft/60",
              )}
            >
              <Icon className={cn("size-4 shrink-0", tone)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{job.title}</span>
                <span className="text-muted-foreground block truncate text-xs">
                  {job.company_name}
                  <span aria-hidden> · </span>
                  <span className={job.status === "queued" ? undefined : tone}>{job.step || job.problem || label}</span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
