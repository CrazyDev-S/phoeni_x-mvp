"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock } from "lucide-react";
import { toast } from "sonner";

import { Panel } from "@/components/panel";
import { type CheckEvery, MAIL_KEY, SCHEDULE_KEY, mail } from "@/lib/mail";
import { cn } from "@/lib/utils";

const CHOICES: [CheckEvery, string][] = [
  [1, "1 min"],
  [10, "10 min"],
  [30, "30 min"],
  [0, "None"],
];

/**
 * How often every browser with the PhoeniX extension checks which Gmail and
 * Outlook accounts it has open. Every browser online takes the choice at once,
 * over its live line.
 */
export function CheckSchedule() {
  const client = useQueryClient();
  const { data: every } = useQuery({
    queryKey: SCHEDULE_KEY,
    queryFn: mail.schedule,
  });
  const change = useMutation({
    mutationFn: mail.setSchedule,
    onMutate: (next) => client.setQueryData(SCHEDULE_KEY, next),
    onError: (error) => {
      toast.error((error as Error).message);
      void client.invalidateQueries({ queryKey: SCHEDULE_KEY });
    },
    // How long a browser's word counts follows the schedule: statuses change with it.
    onSettled: () => client.invalidateQueries({ queryKey: MAIL_KEY }),
  });

  return (
    <Panel className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
      <Clock className="text-muted-foreground size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold">Scheduled check</p>
        <p className="text-muted-foreground text-xs">
          {every === undefined
            ? " "
            : every
              ? `Each browser with the PhoeniX extension checks which accounts it has open every ${every === 1 ? "minute" : `${every} minutes`}. Tests and emails never wait for it: the browser that has the mailbox sends them at once.`
              : "Browsers check only when a Gmail or Outlook tab opens, on Check now, or when a test or an email waits for them."}
        </p>
      </div>
      <div
        role="radiogroup"
        aria-label="Scheduled check"
        className="bg-muted flex shrink-0 gap-0.5 rounded-md p-0.5"
      >
        {CHOICES.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={every === value}
            disabled={every === undefined}
            onClick={() => every !== value && change.mutate(value)}
            className={cn(
              "flex h-6 items-center rounded-[5px] px-2.5 text-xs font-medium tabular-nums transition-colors",
              every === value
                ? "bg-brand text-brand-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
    </Panel>
  );
}
