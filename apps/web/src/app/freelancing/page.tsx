"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { AIPanel, TasksPanel } from "@/components/freelancing/dashboard/ai-usage";
import { BidsPanel, WaitingPanel } from "@/components/freelancing/dashboard/bids";
import { PostingsPanel, SkillsPanel } from "@/components/freelancing/dashboard/postings";
import { PageHero } from "@/components/page-hero";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { request } from "@/lib/api";
import { dashboardKey, formatCount, formatUsd, RANGES, type Dashboard, type Range } from "@/lib/dashboard";
import { cn } from "@/lib/utils";

const RANGE_KEY = "ra.dashboard.days";
const RANGE_LABEL: Record<Range, string> = { 7: "Week", 30: "Month", 90: "3 months" };

export default function FreelancingOverviewPage() {
  const [days, setDays, ready] = useRange();
  const [focusedCategory, setCategory] = useState<string | null>(null);
  const [focusedTask, setTask] = useState<string | null>(null);
  const query = useQuery({
    queryKey: dashboardKey(days),
    queryFn: () => request<Dashboard>(`/api/v1/freelancing/dashboard?days=${days}`),
    // Not before the saved range is known, so a "3 months" user never loads a month first.
    enabled: ready,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const data = query.data;
  // A focus the data no longer has (a range without that category) lets go instead of dimming everything.
  const category = data?.postings.series.some((s) => s.key === focusedCategory) ? focusedCategory : null;
  const task = data?.ai.tasks.some((t) => t.key === focusedTask) ? focusedTask : null;

  const bids = data ? data.bids.email + data.bids.proposal : 0;
  return (
    <div className="space-y-3">
      <PageHero
        title="Overview"
        stats={
          data && [
            { value: formatCount(data.postings.total), label: "Postings" },
            { value: formatCount(bids), label: bids === 1 ? "Bid" : "Bids" },
            // Per posting: an email and a proposal to the same client wait on one reply.
            {
              value: data.bids.postings
                ? `${formatCount(data.bids.replied)} of ${formatCount(data.bids.postings)}`
                : "0",
              label: data.bids.postings === 1 ? "Client replied" : "Clients replied",
            },
            { value: formatUsd(data.ai.cost_usd), label: "AI spend" },
          ]
        }
        actions={
          <Tabs value={String(days)} onValueChange={(v) => setDays(Number(v) as Range)}>
            <TabsList>
              {RANGES.map((r) => (
                <TabsTrigger key={r} value={String(r)}>
                  {RANGE_LABEL[r]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
      />

      {query.isError && !data ? (
        <ErrorAlert title="The overview could not load">{(query.error as Error).message}</ErrorAlert>
      ) : !data ? (
        <Loading />
      ) : (
        // A new range keeps the last one on screen, quieted, until it arrives.
        <div className={cn("grid gap-3 transition-opacity xl:grid-cols-3", query.isPlaceholderData && "opacity-60")}>
          <PostingsPanel data={data} focus={category} onFocus={setCategory} />
          <SkillsPanel data={data} focus={category} onFocus={setCategory} />
          <BidsPanel data={data} />
          <WaitingPanel data={data} updatedAt={query.dataUpdatedAt} />
          <AIPanel data={data} focus={task} onFocus={setTask} />
          <TasksPanel data={data} focus={task} onFocus={setTask} />
        </div>
      )}
    </div>
  );
}

/** The range the user last chose, kept in this browser. */
function useRange(): [Range, (r: Range) => void, boolean] {
  const [days, setDays] = useState<Range>(30);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const saved = Number(localStorage.getItem(RANGE_KEY));
    if (RANGES.includes(saved as Range)) setDays(saved as Range);
    setReady(true);
  }, []);
  return [
    days,
    (r) => {
      setDays(r);
      localStorage.setItem(RANGE_KEY, String(r));
    },
    ready,
  ];
}

function Loading() {
  return (
    <div className="grid gap-3 xl:grid-cols-3">
      {[0, 1, 2].map((row) => (
        <div key={row} className="contents">
          <Skeleton className="h-[300px] rounded-lg xl:col-span-2" />
          <Skeleton className="h-[300px] rounded-lg" />
        </div>
      ))}
    </div>
  );
}
