"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Briefcase,
  Clock,
  Inbox,
  List,
  MailCheck,
  RotateCw,
  Send,
  TriangleAlert,
  X,
} from "lucide-react";
import Link from "next/link";
import { type ComponentType, useState } from "react";

import { EmptyState } from "@/components/empty-state";
import { ErrorAlert } from "@/components/error-alert";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Chip, ChipCount } from "@/components/ui/chip";
import { timeAgo } from "@/lib/freelancing";
import {
  type Mailbox,
  MAIL_KEY,
  type OutboxEmail,
  type OutboxStatus,
  UPWORK_MAIL_KEY,
  mail,
} from "@/lib/mail";
import { cn } from "@/lib/utils";

const MARK: Record<
  OutboxStatus,
  { Icon: ComponentType<{ className?: string }>; tone: string; label: string }
> = {
  queued: { Icon: Clock, tone: "text-brand-ink", label: "Waiting to go" },
  sending: { Icon: Send, tone: "text-brand-ink", label: "Sending" },
  sent: { Icon: MailCheck, tone: "text-success", label: "Sent" },
  failed: { Icon: TriangleAlert, tone: "text-destructive", label: "Failed" },
};

const FILTERS: {
  id: string;
  label: string;
  statuses: OutboxStatus[] | null;
}[] = [
  { id: "all", label: "All", statuses: null },
  { id: "waiting", label: "Waiting", statuses: ["queued", "sending"] },
  { id: "sent", label: "Sent", statuses: ["sent"] },
  { id: "failed", label: "Failed", statuses: ["failed"] },
];

/** Every email the user has sent or is sending, from an Upwork posting or an Outreach list, newest first. */
export function OutboxList({
  outbox,
  mailboxes,
}: {
  outbox: OutboxEmail[];
  mailboxes: Mailbox[];
}) {
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const count = (statuses: OutboxStatus[] | null) =>
    statuses
      ? outbox.filter((e) => statuses.includes(e.status)).length
      : outbox.length;
  const shown = FILTERS.find((f) => f.id === filter)!;
  const rows = outbox.filter(
    (e) => !shown.statuses || shown.statuses.includes(e.status),
  );
  // A failed email whose mailbox is gone goes again from the first that can send.
  const fallback = mailboxes.find((m) => !m.problem) ?? mailboxes[0];

  if (!outbox.length) {
    return (
      <Panel>
        <EmptyState
          icon={<Inbox />}
          title="Nothing sent yet"
          description="Emails to Upwork clients and from Outreach lists wait here while they go out, and stay as a record once sent."
        />
      </Panel>
    );
  }

  return (
    <Panel>
      <div className="flex flex-wrap gap-1 border-b p-2">
        {FILTERS.filter((f) => !f.statuses || count(f.statuses) > 0).map(
          (f) => (
            <Chip
              key={f.id}
              size="sm"
              active={f.id === filter}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              <ChipCount>{count(f.statuses)}</ChipCount>
            </Chip>
          ),
        )}
      </div>
      {rows.length ? (
        <ul className="divide-y">
          {rows.map((e) => (
            <OutboxRow
              key={e.id}
              email={e}
              open={open === e.id}
              onToggle={() => setOpen(open === e.id ? null : e.id)}
              fallback={fallback}
            />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground px-3 py-6 text-center text-xs">
          Nothing here
        </p>
      )}
    </Panel>
  );
}

function OutboxRow({
  email: e,
  open,
  onToggle,
  fallback,
}: {
  email: OutboxEmail;
  open: boolean;
  onToggle: () => void;
  fallback: Mailbox | undefined;
}) {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: MAIL_KEY });
    void client.invalidateQueries({ queryKey: UPWORK_MAIL_KEY });
  };
  const retry = useMutation({
    mutationFn: () => mail.retry(e.id, e.mailbox_id ? undefined : fallback?.id),
    onSuccess: refresh,
  });
  const cancel = useMutation({
    mutationFn: () => mail.cancel(e.id),
    onSuccess: refresh,
  });
  const { Icon, tone, label } = MARK[e.status];
  const when =
    e.status === "sent" && e.sent_at
      ? `sent ${timeAgo(e.sent_at)}`
      : e.status === "queued" &&
          e.send_after &&
          new Date(e.send_after) > new Date()
        ? "retries soon"
        : timeAgo(e.created_at);
  const where =
    e.source === "upwork"
      ? e.job_id && {
          href: `/freelancing/jobs?job=${e.job_id}`,
          Icon: Briefcase,
        }
      : e.outreach_list_id && {
          href: `/remote/outreach?list=${e.outreach_list_id}${e.outreach_contact_id ? `&contact=${e.outreach_contact_id}` : ""}`,
          Icon: List,
        };
  const problem = (retry.error ?? cancel.error) as Error | null;

  return (
    <li>
      <div className="flex items-center gap-2.5 px-3 py-1.5">
        <Icon className={cn("size-4 shrink-0", tone)} />
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="min-w-0 flex-1 text-left outline-none focus-visible:underline"
        >
          <span className="flex items-baseline gap-2 truncate text-[13px]">
            <span className="truncate font-medium">
              {e.to_name || e.to_email}
            </span>
            {e.to_name && (
              <span className="text-muted-foreground truncate text-xs">
                {e.to_email}
              </span>
            )}
            <span className="text-muted-foreground truncate">
              — {e.subject}
            </span>
          </span>
          <span className="text-muted-foreground block truncate text-xs">
            <span className={e.status === "failed" ? tone : undefined}>
              {e.problem || label}
            </span>
            <span aria-hidden> · </span>
            {when}
            {e.from_email && ` · from ${e.from_email}`}
          </span>
        </button>
        {where ? (
          <Link
            href={where.href}
            className="text-muted-foreground hover:text-foreground hidden max-w-64 shrink-0 items-center gap-1 truncate text-xs md:inline-flex"
            title={e.about}
          >
            <where.Icon className="size-3 shrink-0" />
            <span className="truncate">{e.about}</span>
          </Link>
        ) : (
          e.about && (
            <span className="text-muted-foreground hidden max-w-64 truncate text-xs md:inline">
              {e.about}
            </span>
          )
        )}
        {e.status === "failed" && (
          <Button
            size="xs"
            variant="outline"
            disabled={retry.isPending || (!e.mailbox_id && !fallback)}
            onClick={() => retry.mutate()}
            title={
              e.mailbox_id
                ? "Send it again"
                : fallback
                  ? `Send it again from ${fallback.email}`
                  : "Add a mailbox first"
            }
          >
            <RotateCw />
            Again
          </Button>
        )}
        {(e.status === "queued" || e.status === "failed") && (
          <Button
            size="xs"
            variant="ghost"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
            aria-label={e.status === "queued" ? "Don't send" : "Let it go"}
            title={
              e.status === "queued" ? "Take it out before it goes" : "Let it go"
            }
            className="hover:text-destructive"
          >
            <X />
          </Button>
        )}
      </div>
      {problem && (
        <div className="px-3 pb-2">
          <ErrorAlert>{problem.message}</ErrorAlert>
        </div>
      )}
      {open && (
        <div className="animate-in fade-in slide-in-from-top-1 bg-muted/30 border-t px-10 py-2">
          <p className="text-[13px] font-medium">{e.subject}</p>
          <p className="text-muted-foreground mt-1 max-h-72 overflow-y-auto text-[13px] whitespace-pre-wrap">
            {e.body}
          </p>
        </div>
      )}
    </li>
  );
}
