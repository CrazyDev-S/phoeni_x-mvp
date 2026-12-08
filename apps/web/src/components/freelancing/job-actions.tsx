"use client";

import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { request } from "@/lib/api";
import { invalidateFreelancing, patchJob, type JobCard } from "@/lib/freelancing";
import { cn } from "@/lib/utils";

const JOBS = "/api/v1/freelancing/jobs";

/** Read or unread for this user. The row changes at once; the server catches up. */
export function useJobRead() {
  const queryClient = useQueryClient();
  return (job: Pick<JobCard, "id" | "read_at">, read: boolean) => {
    if (Boolean(job.read_at) === read) return;
    patchJob(queryClient, job.id, { read_at: read ? new Date().toISOString() : null });
    request<JobCard>(`${JOBS}/${job.id}/read`, { method: read ? "POST" : "DELETE" })
      .catch((error: Error) => toast.error(error.message))
      .finally(() => queryClient.invalidateQueries({ queryKey: ["freelancing", "jobs"] }));
  };
}

/**
 * Delete from the shared list, for everyone, with a moment to take it back.
 * Teammates' proposals and tracks on the posting are kept.
 */
export function useJobDelete() {
  const queryClient = useQueryClient();
  const restore = (job: Pick<JobCard, "id" | "title">) =>
    request<JobCard>(`${JOBS}/${job.id}/restore`, { method: "POST" })
      .then(() => toast.success(`Restored “${job.title}”`))
      .catch((error: Error) => toast.error(error.message))
      .finally(() => invalidateFreelancing(queryClient));

  return (job: Pick<JobCard, "id" | "title">) => {
    patchJob(queryClient, job.id, null);
    request<JobCard>(`${JOBS}/${job.id}`, { method: "DELETE" })
      .then(() =>
        toast("Deleted for everyone", {
          description: job.title,
          action: { label: "Undo", onClick: () => restore(job) },
        }),
      )
      .catch((error: Error) => toast.error(error.message))
      .finally(() => invalidateFreelancing(queryClient));
  };
}

/** The unread dot at the front of a row. A press flips it either way. */
export function ReadDot({ job, className }: { job: Pick<JobCard, "id" | "read_at" | "title">; className?: string }) {
  const setRead = useJobRead();
  const unread = !job.read_at;
  const label = unread ? "Mark as read" : "Mark as unread";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${job.title}`}
          aria-pressed={!unread}
          onClick={(event) => {
            event.stopPropagation();
            setRead(job, unread);
          }}
          className={cn(
            "group/dot focus-visible:ring-ring grid size-5 place-items-center rounded-full outline-none focus-visible:ring-2",
            className,
          )}
        >
          <span
            className={cn(
              "size-2 rounded-full transition-all duration-200 ease-out",
              unread
                ? "bg-brand scale-100 shadow-[0_0_0_3px_color-mix(in_oklab,var(--brand)_18%,transparent)] group-hover/dot:scale-125"
                : "ring-muted-foreground/50 scale-75 opacity-0 ring-1 group-hover/dot:opacity-100 group-focus-visible/dot:opacity-100",
            )}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
