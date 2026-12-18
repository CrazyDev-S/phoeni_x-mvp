"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, ExternalLink, FileText, RotateCcw, SkipForward } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { Panel } from "@/components/panel";
import { CodeEntry } from "@/components/remote/auto-apply/code-entry";
import { LiveBrowser } from "@/components/remote/auto-apply/live-browser";
import { PostingView } from "@/components/remote/auto-apply/posting-view";
import { Questions } from "@/components/remote/auto-apply/questions";
import { ResumePicker } from "@/components/remote/auto-apply/resume-picker";
import { StepStrip } from "@/components/remote/auto-apply/step-strip";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AUTO_APPLY_KEY, autoApply, type ApplyJob, type AutoApply } from "@/lib/auto-apply";
import { formatDateTime } from "@/lib/format";
import { tailoredPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

/**
 * The page fills the window below the job's own lines, as a tab would, less the
 * line saying what is wrong when there is one, and less whatever the page puts
 * above them (`--above`, the proxy bar in the app). What the job asks of the
 * user sits beside it and is never taller.
 */
const ROOM = {
  page: "h-[max(400px,calc(100svh_-_13.5rem_-_var(--above,0px)))]",
  side: "max-h-[max(400px,calc(100svh_-_13.5rem_-_var(--above,0px)))]",
};
const ROOM_UNDER_NOTICE = {
  page: "h-[max(400px,calc(100svh_-_16.75rem_-_var(--above,0px)))]",
  side: "max-h-[max(400px,calc(100svh_-_16.75rem_-_var(--above,0px)))]",
};

/**
 * One job, watched from start to end in its browser: the posting while it waits
 * and its resume is made, the live page while it fills the form, and the page it
 * was left on after. Whatever only the user can give goes beside the page, never
 * in its place. `after` is the job that follows it; `next` is what a queued one waits for.
 */
export function JobStage({
  job,
  after,
  next,
  resumes,
}: {
  job: ApplyJob;
  after?: ApplyJob;
  next: ReactNode;
  resumes: AutoApply["resumes"];
}) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: AUTO_APPLY_KEY });
  const act = useMutation({
    mutationFn: (what: "retry" | "skip" | "sent") => autoApply.act(job.id, what),
    onSettled: refresh,
  });
  const answer = useMutation({
    mutationFn: (answers: Record<string, string>) => autoApply.answer(job.id, answers),
    onSettled: refresh,
  });
  const submitCode = useMutation({
    mutationFn: (code: string) => autoApply.submitCode(job.id, code),
    onSettled: refresh,
  });
  const error = (act.error ?? answer.error ?? submitCode.error) as Error | null;
  const unsure = job.status === "waiting" && !job.live && Boolean(job.submitted_at);
  const stuck = job.status === "waiting" && !job.live;
  const needsResume = job.step === "Pick a resume for this job";
  const needsCode = stuck && !job.questions.length && /check your email|security code|verification code/i.test(job.problem);
  const room = job.problem ? ROOM_UNDER_NOTICE : ROOM;
  const line = lineFor(job, next);

  const ask = needsResume ? (
    <ResumePicker key={job.id} job={job} resumes={resumes} onDone={refresh} />
  ) : needsCode ? (
    <CodeEntry
      key={job.id}
      pending={submitCode.isPending || job.has_pending_code}
      onSubmit={(code) => submitCode.mutate(code)}
    />
  ) : job.questions.length > 0 ? (
    <Questions
      key={job.id}
      jobId={job.id}
      questions={job.questions}
      busy={answer.isPending}
      onAnswer={(answers) => answer.mutate(answers)}
    />
  ) : null;

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{job.title}</h2>
          <p className="text-muted-foreground truncate text-xs">
            {[job.company_name, job.location, job.cost_usd_micros >= 5000 ? `$${(job.cost_usd_micros / 1e6).toFixed(2)} AI cost` : ""]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {job.tailored_resume_id && (
          <Button asChild size="sm" variant="outline">
            <Link href={tailoredPath(job.tailored_resume_id)}>
              <FileText />
              Resume
            </Link>
          </Button>
        )}
        <Button asChild size="sm" variant="outline">
          <a href={job.url} target="_blank" rel="noreferrer">
            <ExternalLink />
            Posting
          </a>
        </Button>
        {unsure && (
          <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("sent")}>
            It was sent
          </Button>
        )}
        {(job.status === "failed" || job.status === "skipped" || (stuck && !job.questions.length)) && (
          <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("retry")}>
            <RotateCcw />
            Try again
          </Button>
        )}
        {job.status !== "applied" && job.status !== "skipped" && (
          <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate("skip")}>
            <SkipForward />
            Skip
          </Button>
        )}
      </div>

      <StepStrip job={job} after={after} />
      {error && <ErrorAlert>{error.message}</ErrorAlert>}
      {job.problem && (
        <p className="border-warning/40 bg-warning/10 rounded-md border px-3 py-2 text-[13px]">{job.problem}</p>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        {job.live ? (
          <LiveBrowser
            key={job.id}
            jobId={job.id}
            url={job.url}
            yours={job.status === "waiting"}
            className="min-w-0 lg:flex-1"
          >
            {line}
          </LiveBrowser>
        ) : (
          <PostingView
            jobId={job.id}
            url={job.url}
            last={job.last_page}
            className={cn("min-w-0 lg:flex-1", room.page)}
          >
            {line}
          </PostingView>
        )}
        {ask && <Panel className={cn("shrink-0 overflow-y-auto lg:w-80", room.side)}>{ask}</Panel>}
      </div>
    </div>
  );
}

/**
 * What the job is doing, or how it ended, on the line above its page. A job
 * waiting for the user has none: the notice says what for, and the panel beside asks.
 */
function lineFor(job: ApplyJob, next: ReactNode): ReactNode {
  switch (job.status) {
    case "queued":
      return next;
    case "running":
      return (
        <>
          <Spinner className="size-4" />
          {job.step || "Getting ready…"}
        </>
      );
    case "applied":
      return (
        <span className="text-success flex min-w-0 flex-1 items-center gap-2">
          <CheckCircle2 className="size-4 shrink-0" />
          Application submitted
          {job.submitted_at && (
            <span className="text-muted-foreground ml-auto font-normal">
              {formatDateTime(job.submitted_at, "d MMM, h:mm a")}
            </span>
          )}
        </span>
      );
    case "failed":
      return (
        <span className="text-destructive flex items-center gap-2">
          <AlertCircle className="size-4 shrink-0" />
          Failed
          {job.step && <span className="font-normal">at {job.step}</span>}
        </span>
      );
    case "skipped":
      return <span className="text-muted-foreground">Skipped</span>;
    default:
      return null;
  }
}
