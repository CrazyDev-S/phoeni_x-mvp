"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";

import { HereDot } from "@/components/freelancing/client-watch";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { clientIsHere, type JobWatcher } from "@/lib/freelancing";
import { upworkBrowser } from "@/lib/upwork-browser/browser";
import type { WatchState, WatchView } from "@/lib/upwork-browser/watch";
import { cn } from "@/lib/utils";

import { ago, initials, Stat, useNow } from "./side-parts";

/**
 * The client watch, as the extension's card shows it on Upwork: when the client
 * was last on the posting (teal while they are on it now), the counts that
 * move, and this user's alerts with who relays them to the team.
 */
export function WatchSection({ posting, watch }: { posting: string; watch: WatchView | null }) {
  if (!watch) {
    return (
      <p className="text-muted-foreground border-b px-3 py-2.5 text-xs">
        Open the job&apos;s own page in a tab to watch its client.
      </p>
    );
  }
  if (watch.kind === "loading") {
    return (
      <div className="space-y-2 border-b px-3 py-3" aria-busy>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  // The job side says it for the whole posting; there is no client to watch.
  if (watch.kind === "not_it") return null;
  if (watch.kind === "error") {
    return <p className="text-muted-foreground border-b px-3 py-2.5 text-xs">{watch.error} Trying again shortly.</p>;
  }
  return <Watching posting={posting} state={watch.state} refreshing={watch.refreshing} problem={watch.problem} />;
}

function Watching({
  posting,
  state,
  refreshing,
  problem,
}: {
  posting: string;
  state: WatchState;
  refreshing?: boolean;
  problem?: string;
}) {
  const now = useNow();
  const [pending, setPending] = useState<boolean | null>(null);
  const notify = pending ?? state.notify;
  const seenAt = state.activity.last_client_activity ?? null;
  const here = clientIsHere(seenAt);
  const others = state.watchers.filter((w) => !w.you);

  const toggle = async () => {
    setPending(!notify);
    try {
      await upworkBrowser.setNotify(posting, !notify);
    } finally {
      setPending(null);
    }
  };

  return (
    <section
      aria-label="Client watch"
      className={cn("space-y-3 border-b px-3 py-3 transition-colors duration-500", here && "bg-brand/6")}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground text-[11px] font-medium">
            {here ? "Client is on this job" : "Client last active"}
          </p>
          <p
            className={cn(
              "flex items-center gap-2 text-lg leading-7 font-semibold tabular-nums",
              here && "text-brand-ink",
            )}
          >
            {here && <HereDot />}
            {seenAt ? ago(Date.parse(seenAt), now) : "Not seen yet"}
          </p>
        </div>
        {refreshing && <RefreshCw className="text-muted-foreground mt-1 size-3.5 animate-spin" aria-label="Checking" />}
      </div>

      <dl className="grid grid-cols-4 gap-1">
        <Stat label="Proposals" value={state.total_applicants} />
        <Stat label="Interviewing" value={state.activity.total_invited_to_interview} />
        <Stat label="Invites" value={state.activity.invites_sent} />
        <Stat label="Hired" value={state.activity.total_hired} />
      </dl>

      <div className="flex items-center gap-2">
        <Switch
          size="sm"
          checked={notify}
          disabled={pending !== null}
          onCheckedChange={() => void toggle()}
          aria-label={notify ? "Turn your alerts off" : "Check this job myself and alert me"}
          title={notify ? "Turn your alerts off" : "Check this job myself and alert me"}
        />
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{whoLine(state, notify)}</span>
        <Faces watchers={others} />
      </div>
      {problem && <p className="text-destructive text-xs">{problem}</p>}
    </section>
  );
}

function whoLine(state: WatchState, notify: boolean): string {
  const relay = state.watchers.find((w) => w.relay && !w.you);
  if (notify) return state.relay ? "You relay this job to the team" : `Alerts on · ${relay?.name ?? "a teammate"} relays`;
  return relay ? `${relay.name} relays · you get their alerts` : "Alerts off · nobody relays this job";
}

function Faces({ watchers }: { watchers: JobWatcher[] }) {
  if (!watchers.length) return null;
  const shown = watchers.slice(0, 3);
  return (
    <span
      className="flex -space-x-1.5"
      title={watchers.map((w) => w.name + (w.relay ? " (relays)" : "")).join(", ")}
    >
      {shown.map((w, index) => (
        <span
          key={`${index}-${w.name}`}
          className={cn(
            "bg-muted ring-card grid size-5 place-items-center rounded-full text-[9px] font-semibold ring-2",
            w.relay && "bg-brand text-brand-foreground",
          )}
        >
          {initials(w.name)}
        </span>
      ))}
      {watchers.length > shown.length && (
        <span className="bg-muted ring-card grid size-5 place-items-center rounded-full text-[9px] font-semibold ring-2">
          +{watchers.length - shown.length}
        </span>
      )}
    </span>
  );
}
