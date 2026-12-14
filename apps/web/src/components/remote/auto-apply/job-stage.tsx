"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, ExternalLink, FileText, Mail, RotateCcw, SkipForward } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { Panel } from "@/components/panel";
import { LiveBrowser } from "@/components/remote/auto-apply/live-browser";
import { Questions } from "@/components/remote/auto-apply/questions";
import { ResumePicker } from "@/components/remote/auto-apply/resume-picker";
import { StepStrip } from "@/components/remote/auto-apply/step-strip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { formatDateTime } from "@/lib/format";
import { AUTO_APPLY_KEY, autoApply, type ApplyJob, type AutoApply } from "@/lib/auto-apply";
import { request } from "@/lib/api";
import { tailoredPath } from "@/lib/routes";

/**
 * One job: its browser while it runs, its questions when it is stuck, its result after.
 * `after` is the job that follows it; `next` is what a queued one waits for.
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
      {job.problem && job.status !== "failed" && job.status !== "skipped" && (
        <p className="border-warning/40 bg-warning/10 rounded-md border px-3 py-2 text-[13px]">{job.problem}</p>
      )}

      {job.live ? (
        <LiveBrowser key={job.id} jobId={job.id} url={job.url} yours={job.status === "waiting"} />
      ) : needsResume ? (
        <Panel>
          <ResumePicker key={job.id} job={job} resumes={resumes} onDone={refresh} />
        </Panel>
      ) : needsCode ? (
        <CodeEntry
          key={job.id}
          pending={submitCode.isPending || job.has_pending_code}
          onSubmit={(code) => submitCode.mutate(code)}
        />
      ) : job.questions.length > 0 ? (
        /* Split: job posting on left, questions form on right */
        <div className="flex gap-3" style={{ height: "clamp(400px, calc(100vh - 10rem), 900px)" }}>
          <div className="hidden min-h-0 flex-1 lg:block">
            <JobWebView jobId={job.id} url={job.url} className="h-full" />
          </div>
          <Panel className="w-80 shrink-0 overflow-y-auto">
            <Questions
              key={job.id}
              jobId={job.id}
              questions={job.questions}
              busy={answer.isPending}
              onAnswer={(answers) => answer.mutate(answers)}
            />
          </Panel>
        </div>
      ) : job.status === "applied" ? (
        <Panel className="p-4 space-y-2">
          <div className="flex items-center gap-2 text-success text-sm font-semibold">
            <CheckCircle2 className="size-4 shrink-0" />
            Application submitted
            {job.submitted_at && (
              <span className="text-muted-foreground font-normal ml-auto text-xs">
                {formatDateTime(job.submitted_at, "d MMM, h:mm a")}
              </span>
            )}
          </div>
          {job.tailored_resume_id && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <FileText className="size-3.5 shrink-0" />
              <Link href={tailoredPath(job.tailored_resume_id)} className="hover:underline hover:text-foreground">
                View tailored resume
              </Link>
            </div>
          )}
          {job.cost_usd_micros >= 5000 && (
            <p className="text-xs text-muted-foreground">AI cost: ${(job.cost_usd_micros / 1e6).toFixed(2)}</p>
          )}
        </Panel>
      ) : job.status === "failed" || job.status === "skipped" ? (
        <Panel className="p-4 space-y-2">
          <div className={`flex items-center gap-2 text-sm font-semibold ${job.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
            <AlertCircle className="size-4 shrink-0" />
            {job.status === "failed" ? "Failed" : "Skipped"}
            {job.step && <span className="font-normal text-xs ml-1">· at {job.step}</span>}
          </div>
          {job.problem && (
            <p className="text-xs text-muted-foreground leading-relaxed">{job.problem}</p>
          )}
        </Panel>
      ) : job.status === "queued" ? (
        <JobWebView jobId={job.id} url={job.url}>
          {next}
        </JobWebView>
      ) : (
        <JobWebView jobId={job.id} url={job.url}>
          <Spinner className="size-4" />
          {job.step || "Getting ready…"}
        </JobWebView>
      )}
    </div>
  );
}

/** Paste the email verification code so the backend can enter it into the form. */
function CodeEntry({ pending, onSubmit }: { pending: boolean; onSubmit: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <Panel className="p-6 space-y-4">
      <div className="flex items-start gap-3">
        <Mail className="text-muted-foreground mt-0.5 size-5 shrink-0" />
        <div className="space-y-1">
          <p className="text-sm font-medium">Check your email for a verification code</p>
          <p className="text-muted-foreground text-xs leading-relaxed">
            The site sent a one-time code to your email. Paste it here and the AI will enter it into the form automatically.
          </p>
        </div>
      </div>
      <div className="flex gap-2">
        <Input
          className="max-w-[14rem] font-mono tracking-widest"
          placeholder="e.g. 46333190"
          value={code}
          disabled={pending}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && code.trim() && !pending) onSubmit(code.trim()); }}
        />
        <Button
          variant="brand"
          disabled={!code.trim() || pending}
          onClick={() => onSubmit(code.trim())}
        >
          {pending ? <Spinner /> : null}
          {pending ? "Submitting…" : "Submit"}
        </Button>
      </div>
    </Panel>
  );
}

/**
 * Shows the job posting as a real-browser screenshot from the backend Playwright.
 * No iframe / no X-Frame-Options — the backend navigates and returns a JPEG.
 */
function JobWebView({
  jobId,
  url,
  children,
  className,
}: {
  jobId: string;
  url: string;
  children?: ReactNode;
  className?: string;
}) {
  const src = `/api/v1/remote/auto-apply/jobs/${jobId}/screenshot`;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  // Reset when job changes
  useEffect(() => { setLoaded(false); setFailed(false); }, [jobId]);

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-md border ${className ?? ""}`}
      style={className ? undefined : { height: "clamp(400px, calc(100vh - 10rem), 900px)" }}
    >
      {/* Browser address bar */}
      <div className="bg-muted/40 flex h-9 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <div className="bg-background text-muted-foreground flex min-w-0 flex-1 items-center gap-1.5 rounded border px-2 py-1 font-mono">
          <ExternalLink className="size-3 shrink-0 opacity-50" />
          <span className="truncate">{url}</span>
        </div>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 transition-colors"
        >
          Open ↗
        </a>
      </div>

      {/* Status strip — spinner + step while AI is working */}
      {children != null && (
        <div className="bg-card flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs font-medium">
          {children}
        </div>
      )}

      {/* Screenshot — real browser render from backend Playwright */}
      <div className="relative min-h-0 flex-1 overflow-y-auto bg-white">
        {!loaded && !failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground">
            <Spinner className="size-5" />
            <p className="text-xs">Opening in browser…</p>
          </div>
        )}
        {failed && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
            <p className="text-sm">Could not load preview.</p>
            <Button asChild size="sm" variant="outline">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink className="size-3.5" /> Open posting
              </a>
            </Button>
          </div>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={jobId}
          src={src}
          alt="Job posting"
          className="w-full"
          style={{ display: loaded ? "block" : "none" }}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      </div>
    </div>
  );
}
