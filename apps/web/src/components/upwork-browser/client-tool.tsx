"use client";

import { useQueryClient } from "@tanstack/react-query";
import { RotateCw, UserSearch } from "lucide-react";

import { CopyButton } from "@/components/freelancing/profile-writing";
import { Button } from "@/components/ui/button";
import { channelCount, SURE, type ClientIdentity } from "@/lib/client-finder";
import type { JobDetail } from "@/lib/freelancing";
import { findClient, useClientFind } from "@/lib/upwork-browser/find-client";
import { cn } from "@/lib/utils";

import { ContactCard, contactText, Marks } from "./contact-card";
import { ago, elapsed, ToolRow, useNow } from "./side-parts";

/**
 * Who the posting's client is: the server searches the web from everything
 * the posting's page holds (read from its tab here, hidden parts and Upwork's
 * own store included), and the answer lives on the shared posting, so a
 * teammate's lookup shows here too, running and found. The job list's panel
 * can start it too (`find-client`), and then it shows here starting.
 */
export function ClientTool({
  job,
  posting,
  open,
  onOpen,
}: {
  job: JobDetail;
  posting: string;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const now = useNow();
  const local = useClientFind(posting);
  const found = job.client_identity ?? null;
  const search = job.client_search ?? null;
  const running = local.starting || Boolean(search?.running);
  const error = running ? null : (local.error ?? search?.error ?? null);
  const searcher = search?.running && search.by && !search.by.you ? search.by.name : null;
  const contacts = found?.contacts ?? [];
  const ways = channelCount(contacts);

  const find = () => {
    onOpen(true);
    void findClient(job, queryClient);
  };

  return (
    <ToolRow
      icon={<UserSearch />}
      running={running}
      title={
        running
          ? searcher
            ? `${searcher} is searching`
            : "Finding the client"
          : found
            ? found.person || found.company || "Client not identified"
            : "Find the client"
      }
      meta={
        running ? (
          elapsed(search?.running ? Date.parse(search.started_at) : local.since, now)
        ) : found ? (
          ways ? (
            <Marks contacts={contacts} />
          ) : (
            SURE[found.confidence]
          )
        ) : error ? (
          "Try again"
        ) : (
          "Find"
        )
      }
      open={found ? open : null}
      onToggle={() => (found ? onOpen(!open) : !running && find())}
      error={error}
    >
      {found && <ClientFound found={found} running={running} onFindAgain={find} />}
    </ToolRow>
  );
}

/**
 * A found client: who they are and how sure, each contact with every way to
 * reach them, and the clues from the page that led there. Shown in the tab's
 * side bar and in the job list's panel alike.
 */
export function ClientFound({
  found,
  running,
  onFindAgain,
}: {
  found: ClientIdentity;
  running: boolean;
  onFindAgain: () => void;
}) {
  const now = useNow();
  const contacts = found.contacts ?? [];
  const ways = channelCount(contacts);
  return (
    <>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold",
            found.confidence === "high" ? "bg-brand/15 text-brand-ink" : "bg-muted text-muted-foreground",
          )}
        >
          {SURE[found.confidence]}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {[found.person, found.company].filter(Boolean).join(" · ") || "Not identified"}
        </span>
      </div>
      {found.summary && <p className="text-muted-foreground text-xs leading-relaxed">{found.summary}</p>}
      {contacts.length ? (
        <ol className={cn("space-y-3 transition-opacity", running && "opacity-50")}>
          {contacts.map((contact, index) => (
            <ContactCard
              key={`${contact.kind}:${contact.name}:${index}`}
              contact={contact}
              domain={found.domain ?? ""}
              index={index}
            />
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground text-xs">No way to reach them found.</p>
      )}
      {found.clues.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label="Clues from the page">
          {found.clues.map((clue) => (
            <li key={clue} title={clue} className="bg-muted text-muted-foreground max-w-full truncate rounded px-1.5 py-0.5 text-[11px]">
              {clue}
            </li>
          ))}
        </ul>
      )}
      <div className="text-muted-foreground flex items-center gap-1 text-[11px]">
        <span className="min-w-0 flex-1 truncate">
          Found by {found.found_by?.you ? "you" : (found.found_by?.name ?? "a teammate")}{" "}
          {ago(Date.parse(found.found_at), now)}
        </span>
        {ways > 0 && <CopyButton text={contacts.map(contactText).join("\n\n")} label="Copy all" />}
        <Button
          size="icon-xs"
          variant="ghost"
          onClick={onFindAgain}
          disabled={running}
          aria-label="Find again"
          title="Find again"
        >
          <RotateCw className={cn(running && "animate-spin")} />
        </Button>
      </div>
    </>
  );
}
