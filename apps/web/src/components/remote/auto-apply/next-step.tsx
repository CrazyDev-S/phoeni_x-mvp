import { Play, Rocket } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import type { AutoApply } from "@/lib/auto-apply";

/** What a queued job is waiting for, and the button for it when that is the user. */
export function NextStep({ data, busy, onStart }: { data: AutoApply; busy: boolean; onStart: () => void }) {
  if (!data.is_on) {
    const queued = data.counts.queued ?? 0;
    return (
      <EmptyState
        icon={<Rocket />}
        title={`${queued.toLocaleString("en-US")} ${queued === 1 ? "job" : "jobs"} ready, up to ${data.daily_limit} a day`}
        action={
          <Button variant="brand" disabled={busy} onClick={onStart}>
            <Play />
            Start
          </Button>
        }
      />
    );
  }
  if (data.sent_today >= data.daily_limit) {
    return <EmptyState icon={<Rocket />} title={`Today's ${data.daily_limit} are sent. The rest go tomorrow`} />;
  }
  return <>Waiting its turn</>;
}
