import { AlertCircle, Check, ChevronRight, Hand } from "lucide-react";
import { Fragment } from "react";

import { Spinner } from "@/components/ui/spinner";
import type { ApplyJob } from "@/lib/auto-apply";
import { cn } from "@/lib/utils";

const STEPS = ["Select job", "Resume", "Autofill", "Apply"];

/** Which step a job is on: 0 is the first, STEPS.length is past the last, null if unknown. */
function at(job: ApplyJob): number | null {
  if (job.status === "queued") return 0;
  if (job.status === "applied") return STEPS.length;
  if (job.status === "waiting" && job.step === "Pick a resume for this job") return 1;
  if (job.status === "waiting" && job.live) return 3;
  if (job.status === "running") {
    if (!job.step || /^(Starting|Tailoring|Generating)/.test(job.step)) return 1;
    return job.step === "Submitting" ? 3 : 2;
  }
  // failed / skipped — infer last step from step name
  if (!job.step) return 1;
  if (/^(Tailoring|Generating)/.test(job.step)) return 1;
  if (/^(Fill)/.test(job.step)) return 2;
  if (/^(Submit)/.test(job.step)) return 3;
  return 1;
}

/** Where a job is on its way from the queue to applied, and the job after it. */
export function StepStrip({ job, after }: { job: ApplyJob; after?: ApplyJob }) {
  const now = at(job);
  if (now === null) return null;
  const isFailed = job.status === "failed" || job.status === "skipped";
  return (
    <ol className="bg-card flex h-9 min-w-0 items-center gap-1.5 overflow-hidden rounded-md border px-3 text-xs">
      {STEPS.map((label, i) => {
        const current = i === now && job.status !== "queued";
        const done = i < now;
        const errored = current && isFailed;
        return (
          <Fragment key={label}>
            {i > 0 && <ChevronRight aria-hidden className="text-muted-foreground/60 size-3.5 shrink-0" />}
            <li
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-1.5 whitespace-nowrap",
                done ? "text-success" :
                errored ? "text-destructive font-semibold" :
                current ? "text-brand-ink font-semibold" :
                "text-muted-foreground",
              )}
            >
              {done && <Check className="size-3.5" />}
              {current && !isFailed && (job.status === "waiting" ? <Hand className="size-3.5" /> : <Spinner className="size-3.5" />)}
              {errored && <AlertCircle className="size-3.5" />}
              {label}
            </li>
          </Fragment>
        );
      })}
      {after && (
        <li className="text-muted-foreground ml-auto hidden min-w-0 truncate pl-4 sm:block">
          Next: {after.title}, {after.company_name}
        </li>
      )}
    </ol>
  );
}
