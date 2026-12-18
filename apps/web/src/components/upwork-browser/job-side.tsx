"use client";

import { jobUrl } from "@phoenix/upwork-page";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Ban, FolderSearch, KanbanSquare, ListChecks, Send, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useJobRead } from "@/components/freelancing/job-actions";
import { PortfolioList, usePortfolioSearch } from "@/components/freelancing/job-portfolio";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { request } from "@/lib/api";
import {
  applyUrl,
  formatBudget,
  STAGE_LABEL,
  STAGE_TONE,
  timeAgo,
  type JobDetail,
  type PortfolioLink,
} from "@/lib/freelancing";
import { upworkBrowser, useWatch, type TabView } from "@/lib/upwork-browser/browser";
import { clientFindOf } from "@/lib/upwork-browser/find-client";
import { cn } from "@/lib/utils";

import { ClientTool } from "./client-tool";
import { ToolRow } from "./side-parts";
import { WatchSection } from "./watch-section";
import { WriterTool } from "./writer-tool";

const JOBS = "/api/v1/freelancing/jobs";

type Tool = "client" | "portfolio" | "writer";

/**
 * Everything the extension's card offers on a job, beside the job's tab: the
 * posting as the shared list has it, the client watch, and the client finder,
 * related portfolio and proposal writer, one open at a time. Keyed on the
 * posting by its parent, so walking to another job starts fresh.
 */
export function JobSide({ tab, posting }: { tab: TabView; posting: string }) {
  const watch = useWatch(posting);
  const notIt = watch?.kind === "not_it";
  // The tab's page (or its watch) puts the posting in the shared list within
  // seconds of opening it; until then the lookup says 404 and asks again. A
  // posting that is not an IT role never goes in, so it is not asked for.
  const lookup = useQuery({
    queryKey: ["freelancing", "job-key", posting],
    queryFn: () => request<JobDetail>(`${JOBS}/upwork/${posting}`),
    enabled: !notIt,
    retry: false,
    refetchInterval: (query) => (query.state.data ? false : 4_000),
  });
  const id = lookup.data?.id;
  const detail = useQuery({
    queryKey: ["freelancing", "job", id],
    queryFn: () => request<JobDetail>(`${JOBS}/${id}`),
    enabled: Boolean(id),
    placeholderData: lookup.data,
    // A search runs on the server: watch for its answer. Otherwise a teammate's.
    refetchInterval: (query) =>
      query.state.data?.portfolio_search?.running || query.state.data?.client_search?.running ? 3_000 : 30_000,
  });
  const job = detail.data;

  if (watch?.kind === "not_it") return <NotIT category={watch.category} />;
  if (!job) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="space-y-2 border-b p-3" aria-busy>
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-3 w-1/2" />
          <p className="text-muted-foreground pt-1 text-xs">
            {tab.loading ? "Opening the job…" : "Adding this job to the shared list…"}
          </p>
        </div>
        <WatchSection posting={posting} watch={watch} />
      </div>
    );
  }
  return <Loaded tab={tab} posting={posting} job={job} watch={watch} />;
}

/** A posting PhoeniX turned away as not an IT role: what it is, and that it stays out of the list. */
function NotIT({ category }: { category: string | null }) {
  return (
    <div role="status" className="border-warning/40 bg-warning/10 m-3 flex gap-2.5 rounded-md border border-l-[3px] p-3">
      <Ban className="text-warning mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 space-y-0.5">
        <p className="text-warning text-sm font-semibold">Not an IT role</p>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {category ? `${category} work. ` : ""}PhoeniX keeps it out of the job list.
        </p>
      </div>
    </div>
  );
}

function Loaded({
  tab,
  posting,
  job,
  watch,
}: {
  tab: TabView;
  posting: string;
  job: JobDetail;
  watch: ReturnType<typeof useWatch>;
}) {
  const portfolio = usePortfolioSearch(job.id, job);
  // The job list's panel asked for its client: that is what this tab opened for.
  const [tool, setTool] = useState<Tool | null>(() => (clientFindOf(posting).starting ? "client" : null));
  const [picks, setPicks] = useState<PortfolioLink[]>([]);
  const setRead = useJobRead();
  const toggle = (which: Tool) => (open: boolean) => setTool(open ? which : null);

  // Opening a job in a tab reads it, as opening it in the Jobs list does.
  const marked = useRef(false);
  useEffect(() => {
    if (marked.current) return;
    marked.current = true;
    setRead(job, true);
  }, [job, setRead]);

  const terms = [
    formatBudget(job),
    job.duration_label,
    job.workload,
    job.connects_required != null ? `${job.connects_required} Connects` : null,
  ].filter(Boolean) as string[];
  const links = job.portfolio?.links.length;

  return (
    <>
      <header className="space-y-2 border-b p-3">
        <div className="flex items-start gap-2">
          <h2 className="line-clamp-3 min-w-0 flex-1 text-[14px] leading-snug font-semibold" title={job.title}>
            {job.title}
          </h2>
          {job.track_stage && (
            <Link href={`/freelancing/tracking?job=${job.id}`} title="Open the track" className="shrink-0">
              <StatusBadge tone={STAGE_TONE[job.track_stage]}>
                <KanbanSquare />
                {STAGE_LABEL[job.track_stage]}
              </StatusBadge>
            </Link>
          )}
        </div>
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs">
          {terms.map((term, index) => (
            <span key={term} className={cn(index === 0 && "text-foreground font-semibold")}>
              {index > 0 && <span className="mr-1.5">·</span>}
              {term}
            </span>
          ))}
          <span>· {job.published_at ? `posted ${timeAgo(job.published_at)}` : `added ${timeAgo(job.created_at)}`}</span>
        </p>
        {job.deleted_at && (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Trash2 className="text-destructive size-3.5" />
            Deleted from the shared list{job.deleted_by ? ` by ${job.deleted_by.you ? "you" : job.deleted_by.name}` : ""}
          </p>
        )}
        <div className="flex gap-2">
          {tab.kind === "apply" ? (
            <Button size="sm" variant="outline" className="flex-1" onClick={() => upworkBrowser.open(job.url ?? jobUrl(posting))}>
              <ArrowLeft />
              Job page
            </Button>
          ) : (
            <Button
              size="sm"
              variant="brand"
              className="group/apply flex-1"
              onClick={() => upworkBrowser.open(applyUrl(job.upwork_id))}
            >
              <Send className="transition-transform duration-200 group-hover/apply:translate-x-0.5 group-hover/apply:-translate-y-0.5 group-hover/apply:-rotate-6 motion-reduce:transition-none" />
              Apply
            </Button>
          )}
          <Button asChild size="sm" variant="outline" className="flex-1">
            {/* The list's tab, with this job open in its panel. */}
            <Link href={`/freelancing/jobs?job=${job.id}`} scroll={false} onClick={() => upworkBrowser.activate(null)}>
              <ListChecks />
              In Jobs
            </Link>
          </Button>
        </div>
      </header>

      <WatchSection posting={posting} watch={watch} />

      <ClientTool job={job} posting={posting} open={tool === "client"} onOpen={toggle("client")} />

      {tool === "portfolio" ? (
        <PortfolioList
          job={job}
          search={portfolio}
          picked={picks}
          onPick={setPicks}
          onClose={() => setTool(null)}
          className="rounded-none border-0 border-b bg-transparent"
        />
      ) : (
        <ToolRow
          icon={<FolderSearch />}
          running={portfolio.finding}
          title="Related portfolio"
          meta={
            picks.length
              ? `${picks.length} picked`
              : links != null
                ? links
                : portfolio.finding
                  ? ""
                  : "Find"
          }
          open={false}
          error={portfolio.error}
          onToggle={() => {
            setTool("portfolio");
            // Strictly null: a posting fresh from the lookup may not carry the field yet.
            if (job.portfolio === null && !portfolio.finding) portfolio.find();
          }}
        />
      )}

      <WriterTool
        jobId={job.id}
        references={picks}
        onClearReferences={() => setPicks([])}
        open={tool === "writer"}
        onOpen={toggle("writer")}
      />
    </>
  );
}
