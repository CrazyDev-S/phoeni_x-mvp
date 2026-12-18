"use client";

import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { FileText, Mail, MessageSquareReply } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Panel, PanelHead } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/api";
import { formatCount, type Dashboard, type WaitingBid } from "@/lib/dashboard";
import { timeAgo } from "@/lib/freelancing";

import { Legend, useChartView, ViewToggle } from "./chart-parts";
import { DailyChart, DailyTable } from "./daily-chart";

/** Bids sent each day (emails and Upwork proposals) beside the replies received that day. */
export function BidsPanel({ data }: { data: Dashboard }) {
  const [view, setView] = useChartView("bids");
  const [focus, setFocus] = useState<string | null>(null);
  const series = data.bids.series;
  const [email, proposal, emailReplies, messages] = series;
  return (
    <Panel className="xl:col-span-2">
      <PanelHead title="Bids and replies per day" count={formatCount(data.bids.email + data.bids.proposal)}>
        <ViewToggle view={view} onView={setView} />
      </PanelHead>
      <Legend series={series} formatValue={formatCount} focus={focus} onFocus={setFocus} />
      <div className="px-3 pt-1 pb-2">
        {view !== "table" ? (
          <DailyChart
            shape={view}
            days={data.days}
            groups={[
              { label: "Bids sent", series: [email, proposal] },
              { label: "Replies received", series: [emailReplies, messages] },
            ]}
            formatValue={formatCount}
            focus={focus}
            label="Bids sent and replies received per day"
            empty="No bids went out in this range."
          />
        ) : (
          <DailyTable days={data.days} series={series} formatValue={formatCount} />
        )}
      </div>
    </Panel>
  );
}

const DASHBOARD: QueryKey = ["freelancing", "dashboard"];
const TRACKS: QueryKey = ["freelancing", "tracks"];

/**
 * Postings bid on in the range whose client has not answered. Nothing tells
 * PhoeniX when a client writes back, so one click records it: the reply counts
 * on the day it is told. A recorded bid stays out of the list while the data on
 * screen is older than its save (a fetch already in flight, another range's
 * cached copy); data fetched after the save is the server's word, whatever it says.
 */
export function WaitingPanel({ data, updatedAt }: { data: Dashboard; updatedAt: number }) {
  const client = useQueryClient();
  // When each recorded reply was saved; Infinity while its save is on the way.
  const [saved, setSaved] = useState<ReadonlyMap<string, number>>(new Map());
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const emptyNote = useRef<HTMLParagraphElement>(null);
  // A bid whose failed save brought it back, to take the keyboard back to its row.
  const refocus = useRef<string | null>(null);

  useEffect(() => {
    const button = refocus.current && buttons.current.get(refocus.current);
    if (!button) return;
    refocus.current = null;
    if (document.activeElement === document.body) button.focus({ preventScroll: true });
  });

  const recorded = (bid: WaitingBid) => updatedAt <= (saved.get(bid.track_id) ?? -Infinity);
  const waiting = data.bids.waiting.filter((bid) => !recorded(bid));
  const total = data.bids.waiting_total - (data.bids.waiting.length - waiting.length);
  const postings = data.bids.postings;

  const note = (id: string, at: number | null) =>
    setSaved((old) => {
      const next = new Map(old);
      if (at === null) next.delete(id);
      else next.set(id, at);
      return next;
    });
  // Every cached range fetches afresh now, not only the one on screen. Fetches already on the
  // way are cancelled first: one sent before the save (a range's first load too) must not land
  // after it and pass for the server's word.
  const settle = async () => {
    await client.cancelQueries({ queryKey: DASHBOARD });
    client.invalidateQueries({ queryKey: DASHBOARD, refetchType: "all" });
    client.invalidateQueries({ queryKey: TRACKS });
  };
  const send = (bid: WaitingBid, at: string | null) =>
    request(`/api/v1/freelancing/tracks/${bid.track_id}`, {
      method: "PATCH",
      body: JSON.stringify({ client_replied_at: at }),
    });

  function replied(bid: WaitingBid) {
    // Keep the keyboard where it was: on the next bid down, else the one above, else the note.
    let toNote = false;
    if (document.activeElement === buttons.current.get(bid.track_id)) {
      const at = waiting.findIndex((b) => b.track_id === bid.track_id);
      const neighbour = waiting[at + 1] ?? waiting[at - 1];
      if (neighbour) buttons.current.get(neighbour.track_id)?.focus();
      else {
        toNote = true;
        requestAnimationFrame(() => emptyNote.current?.focus());
      }
    }
    note(bid.track_id, Infinity);
    send(bid, new Date().toISOString())
      .then(() => {
        note(bid.track_id, Date.now());
        toast.success(bid.kind === "email" ? "Email reply recorded" : "First message recorded", {
          description: bid.title,
          action: { label: "Undo", onClick: () => undo(bid) },
        });
      })
      .catch((error: Error) => {
        // The row is coming back: if this panel sent the keyboard to the note, bring it home.
        const active = document.activeElement;
        if (toNote && (active === emptyNote.current || active === document.body)) refocus.current = bid.track_id;
        note(bid.track_id, null);
        toast.error(error.message);
      })
      .finally(settle);
  }

  function undo(bid: WaitingBid) {
    // A refetch still carrying the reply would hide the row again for a moment.
    void client.cancelQueries({ queryKey: DASHBOARD });
    note(bid.track_id, null);
    send(bid, null)
      .catch((error: Error) => toast.error(error.message))
      .finally(settle);
  }

  return (
    <Panel className="flex flex-col">
      <PanelHead title="Waiting for a reply" count={total || undefined}>
        {postings > 0 && (
          <span
            className="text-muted-foreground text-xs tabular-nums"
            title="Clients you bid to in this range who have replied, one per posting"
          >
            {formatCount(data.bids.replied)} of {formatCount(postings)} replied
          </span>
        )}
      </PanelHead>
      {waiting.length === 0 ? (
        <p ref={emptyNote} tabIndex={-1} className="text-muted-foreground px-3 py-6 text-center text-xs outline-none">
          {postings === 0 ? "No bids went out in this range." : "Nothing is waiting on a client right now."}
        </p>
      ) : (
        <ul className="max-h-[288px] flex-1 divide-y overflow-auto">
          {waiting.map((bid) => {
            const Icon = bid.kind === "email" ? Mail : FileText;
            return (
              <li key={bid.track_id} className="group flex h-9 items-center gap-2 px-3">
                <Icon
                  role="img"
                  className="text-muted-foreground size-3.5 shrink-0"
                  aria-label={bid.kind === "email" ? "Email bid" : "Upwork proposal"}
                />
                <Link
                  href={`/freelancing/jobs?job=${bid.job_id}`}
                  className="min-w-0 flex-1 truncate text-[13px] hover:underline"
                  title={bid.title}
                >
                  {bid.title}
                </Link>
                <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">{timeAgo(bid.submitted_at)}</span>
                <Button
                  ref={(node) => {
                    if (node) buttons.current.set(bid.track_id, node);
                    else buttons.current.delete(bid.track_id);
                  }}
                  size="xs"
                  variant="outline"
                  className="shrink-0 transition-transform active:scale-95"
                  onClick={() => replied(bid)}
                  aria-label={`Replied: ${bid.title}`}
                  title={bid.kind === "email" ? "The client answered the email" : "The client sent a first message on Upwork"}
                >
                  <MessageSquareReply />
                  Replied
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
