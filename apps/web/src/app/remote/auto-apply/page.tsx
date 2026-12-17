"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, Radar, RefreshCw, Rocket, Square } from "lucide-react";
import { useState } from "react";

import { Above } from "@/components/desktop/above";
import { ProxyBar } from "@/components/desktop/proxy-bar";
import { EmptyState } from "@/components/empty-state";
import { ErrorAlert } from "@/components/error-alert";
import { PageHero } from "@/components/page-hero";
import { Panel } from "@/components/panel";
import { JobQueue } from "@/components/remote/auto-apply/job-queue";
import { JobStage } from "@/components/remote/auto-apply/job-stage";
import { NextStep } from "@/components/remote/auto-apply/next-step";
import { SetupDialog } from "@/components/remote/auto-apply/setup-dialog";
import { siteProgress } from "@/components/remote/auto-apply/site-list";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { AUTO_APPLY_KEY, autoApply, type AutoApply } from "@/lib/auto-apply";
import { useDesktop } from "@/lib/desktop";

export default function AutoApplyPage() {
  const client = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const desktop = useDesktop();
  const { data, error } = useQuery({
    queryKey: AUTO_APPLY_KEY,
    queryFn: autoApply.get,
    refetchInterval: (q) => (q.state.data?.is_on || q.state.data?.jobs.some((j) => j.live) ? 2000 : 15_000),
  });
  const change = useMutation({
    mutationFn: autoApply.change,
    onSuccess: (next: AutoApply) => client.setQueryData(AUTO_APPLY_KEY, next),
  });
  const retryFailed = useMutation({
    mutationFn: autoApply.retryAllFailed,
    onSettled: () => client.invalidateQueries({ queryKey: AUTO_APPLY_KEY }),
  });

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!data) return <Skeleton className="h-96 w-full" />;

  // Nothing picked: a browser waiting for the user keeps the screen, then
  // whatever is running, or else whatever comes first.
  const job =
    data.jobs.find((j) => j.id === picked) ??
    data.jobs.find((j) => j.live && j.status === "waiting") ??
    data.jobs.find((j) => j.status === "running") ??
    data.jobs[0] ??
    null;
  const start = () => {
    // The screen goes to whatever is being applied to, and stays with it from job to job.
    setPicked(null);
    change.mutate({ is_on: true });
  };
  const looking = data.sites.length + data.companies.length > 0;
  const reading = data.job_sites.filter((s) => data.sites.includes(s.id) && s.read < s.companies);
  const problem = change.error as Error | null;

  return (
    <div className="space-y-3">
      <PageHero
        title="Auto apply"
        stats={[
          { value: data.counts.applied ?? 0, label: "Applied" },
          { value: data.counts.waiting ?? 0, label: "Need you" },
          { value: data.counts.queued ?? 0, label: "Queued" },
          { value: `${data.sent_today}/${data.daily_limit}`, label: "Today" },
        ]}
        actions={
          <>
            {data.resumes.length > 0 && (
              <Select value={data.base_resume_id ?? ""} onValueChange={(id) => change.mutate({ base_resume_id: id })}>
                <SelectTrigger aria-label="Resume to apply with" className="w-56">
                  <SelectValue placeholder="Choose your resume" />
                </SelectTrigger>
                <SelectContent>
                  {data.resumes.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.display_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Switch
                size="sm"
                checked={data.auto_resume}
                onCheckedChange={(v) => change.mutate({ auto_resume: v })}
              />
              Auto resume
            </label>
            {(data.counts.failed ?? 0) > 0 && (
              <Button
                variant="outline"
                disabled={retryFailed.isPending}
                onClick={() => retryFailed.mutate()}
              >
                <RefreshCw />
                Retry {data.counts.failed} failed
              </Button>
            )}
            <Button variant="outline" onClick={() => setSetup(true)}>
              <Radar />
              Where to apply
            </Button>
            <Button
              variant={data.is_on ? "outline" : "brand"}
              disabled={change.isPending || (!data.is_on && !looking && !data.jobs.length)}
              onClick={data.is_on ? () => change.mutate({ is_on: false }) : start}
            >
              {data.is_on ? <Square /> : <Play />}
              {data.is_on ? "Stop" : "Start"}
            </Button>
          </>
        }
      />
      {/* The pages here are live in the app: their way out sits on top, to change at any moment. */}
      {desktop && (
        <Above>
          <ProxyBar />
        </Above>
      )}
      {problem && <ErrorAlert>{problem.message}</ErrorAlert>}

      {job ? (
        <div className="grid items-start gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
          <Panel className="max-h-[calc(100svh_-_7.5rem_-_var(--above,0px))] overflow-y-auto">
            <JobQueue
              jobs={data.jobs}
              selected={job.id}
              // Choosing the job being applied to is following along, not staying on it.
              onSelect={(id) => setPicked(data.jobs.some((j) => j.id === id && j.status === "running") ? null : id)}
            />
          </Panel>
          <JobStage
            job={job}
            after={data.jobs.find((j) => j.status === "queued" && j.id !== job.id)}
            next={<NextStep data={data} busy={change.isPending} onStart={start} />}
            resumes={data.resumes}
          />
        </div>
      ) : (
        <Panel>
          <EmptyState
            icon={<Rocket />}
            title={
              !looking
                ? "Choose the job sites to apply from"
                : reading.length
                  ? "Reading the job sites"
                  : "No matching remote jobs in the last 7 days"
            }
            description={reading.map(siteProgress).join(", ")}
            action={
              <Button size="sm" onClick={() => setSetup(true)}>
                <Radar />
                Where to apply
              </Button>
            }
          />
        </Panel>
      )}

      <SetupDialog key={String(setup)} data={data} open={setup} onOpenChange={setSetup} />
    </div>
  );
}
