import { Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { AutoApply } from "@/lib/auto-apply";

/** What a queued job is waiting for, on one line, and the button for it when that is the user. */
export function NextStep({ data, busy, onStart }: { data: AutoApply; busy: boolean; onStart: () => void }) {
  if (!data.is_on) {
    const queued = data.counts.queued ?? 0;
    return (
      <>
        <span className="min-w-0 flex-1 truncate">
          {queued.toLocaleString("en-US")} {queued === 1 ? "job" : "jobs"} ready, up to {data.daily_limit} a day
        </span>
        <Button size="sm" variant="brand" disabled={busy} onClick={onStart}>
          <Play />
          Start
        </Button>
      </>
    );
  }
  if (data.sent_today >= data.daily_limit) return <>Today’s {data.daily_limit} are sent. The rest go tomorrow</>;
  return <>Waiting its turn</>;
}
