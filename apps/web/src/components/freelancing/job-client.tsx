"use client";

import { jobUrl } from "@phoenix/upwork-page";
import { useQueryClient } from "@tanstack/react-query";
import { UserSearch } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { ErrorAlert } from "@/components/error-alert";
import { Panel, PanelHead } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ClientFound } from "@/components/upwork-browser/client-tool";
import { openUpwork } from "@/components/upwork-browser/open-upwork";
import { elapsed, useNow } from "@/components/upwork-browser/side-parts";
import { isDesktop } from "@/lib/desktop";
import { askToFindClient } from "@/lib/extension-bridge";
import type { JobDetail } from "@/lib/freelancing";
import { findClient, useClientFind } from "@/lib/upwork-browser/find-client";
import { cn } from "@/lib/utils";

const EXTENSION_SETTINGS = "/settings?tab=extension";
// The card starts the search once it has read the page: look for it then.
const LOOK_AFTER_MS = [6_000, 15_000, 30_000, 60_000];

export type ClientLookup = ReturnType<typeof useClientLookup>;

/**
 * Finding a posting's client from the job list's panel. The finder reads the
 * posting's own Upwork page, so this opens it: in the desktop app as a tab,
 * which the app reads (`find-client`); in a browser as a new tab, where the
 * extension's card reads it, told to by the portal (`upwork:client`). Either
 * way the search runs on the server and its answer lands on the shared
 * posting, which the panel shows.
 */
export function useClientLookup(job: JobDetail | undefined) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const local = useClientFind(job?.upwork_id ?? "");
  const search = job?.client_search ?? null;
  const running = local.starting || Boolean(search?.running);

  const find = () => {
    if (!job) return;
    if (isDesktop()) return void findClient(job, queryClient);
    // Its own page: a search's slide-over holds less of it.
    const url = jobUrl(job.upwork_id);
    openUpwork(url);
    void askToFindClient(url).then((outcome) => {
      if (outcome.kind === "done") {
        for (const wait of LOOK_AFTER_MS) {
          setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["freelancing", "job", job.id], exact: true }), wait);
        }
        return;
      }
      toast("Find the client on Upwork", {
        description:
          "Click Find the client on the PhoeniX card on the job's page. With the extension connected to this portal, it starts by itself.",
        action: { label: "Extension settings", onClick: () => router.push(EXTENSION_SETTINGS) },
      });
    });
  };

  return {
    find,
    running,
    error: running ? null : (local.error ?? search?.error ?? null),
    since: search?.running ? Date.parse(search.started_at) : local.since,
    /** A teammate's search, when it is theirs. */
    by: search?.running && search.by && !search.by.you ? search.by.name : null,
  };
}

/** The action-row button: shows who the client is, and finds them when no one has yet. */
export function ClientButton({
  job,
  lookup,
  open,
  onOpenChange,
}: {
  job: JobDetail;
  lookup: ClientLookup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const found = job.client_identity ?? null;
  const name = found ? found.person || found.company : "";
  return (
    <Button
      variant="outline"
      aria-pressed={open}
      className={cn(open && "bg-muted")}
      title={found ? undefined : "Open the job on Upwork and find who posted it, with every way to reach them"}
      onClick={() => {
        if (open) return onOpenChange(false);
        onOpenChange(true);
        if (!found && !lookup.running) lookup.find();
      }}
    >
      {lookup.running ? <Spinner /> : <UserSearch />}
      {found ? "Client" : "Find client"}
      {name && <span className="text-muted-foreground max-w-36 truncate text-[11px] font-semibold">{name}</span>}
    </Button>
  );
}

/** Who the client is, under the action row: found, being found, or not looked for yet. */
export function ClientSection({ job, lookup }: { job: JobDetail; lookup: ClientLookup }) {
  const now = useNow();
  const found = job.client_identity ?? null;
  return (
    <Panel className="animate-in fade-in-0 slide-in-from-top-1 duration-200">
      <PanelHead title="Client" count={found?.contacts?.length || undefined} />

      {lookup.error && (
        <div className="p-3">
          <ErrorAlert title="Could not find the client">{lookup.error}</ErrorAlert>
        </div>
      )}

      {found ? (
        <div className="space-y-3 p-3">
          <ClientFound found={found} running={lookup.running} onFindAgain={lookup.find} />
        </div>
      ) : lookup.running ? (
        <div className="space-y-1.5 p-3" aria-busy>
          <p className="text-muted-foreground flex items-center gap-2 pb-1 text-xs">
            <Spinner className="size-3.5" />
            {lookup.by ? `${lookup.by} is searching` : "Reading the Upwork page, then searching the web"}
            <span className="ml-auto tabular-nums">{elapsed(lookup.since, now)}</span>
          </p>
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" style={{ opacity: 1 - i * 0.25 }} />
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-3 p-3">
          <p className="text-muted-foreground flex-1 text-xs">
            Who posted this job and every way to reach them, from its Upwork page and the web.
          </p>
          <Button size="xs" variant="outline" onClick={lookup.find}>
            <UserSearch />
            {lookup.error ? "Try again" : "Find"}
          </Button>
        </div>
      )}
    </Panel>
  );
}
