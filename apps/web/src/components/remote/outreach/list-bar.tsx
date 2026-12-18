"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CircleAlert,
  MailPlus,
  Pause,
  Play,
  Puzzle,
  RotateCw,
  Send,
  Trash2,
  Undo2,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { ConfirmDelete } from "@/components/confirm-delete";
import { ErrorAlert } from "@/components/error-alert";
import { Panel } from "@/components/panel";
import { TabNote } from "@/components/shared/email/mailboxes";
import { useMailState } from "@/components/shared/email/use-mail-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { Mailbox } from "@/lib/mail";
import {
  type ListDetail,
  OUTREACH_KEY,
  type Overview,
  listKey,
  outreach,
} from "@/lib/outreach";
import { cn } from "@/lib/utils";

/** What a list sends with, and what to do with all of it at once. */
export function ListBar({
  list,
  overview,
  onDeleted,
}: {
  list: ListDetail;
  overview: Overview;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const [angle, setAngle] = useState(list.angle);
  const settle = (next: ListDetail) => {
    client.setQueryData(listKey(list.id), next);
    void client.invalidateQueries({ queryKey: OUTREACH_KEY, exact: true });
  };
  const change = useMutation({
    mutationFn: (body: Parameters<typeof outreach.changeList>[1]) =>
      outreach.changeList(list.id, body),
    onSuccess: settle,
  });
  const act = useMutation({
    mutationFn: (what: "prepare" | "pause" | "send" | "hold" | "retry") =>
      ({
        prepare: outreach.prepare,
        pause: outreach.pause,
        send: outreach.send,
        hold: outreach.hold,
        // Sending nothing new lifts the mailbox's hold, and the outbox goes again.
        retry: (id: string) => outreach.send(id, []),
      })[what](list.id),
    onSuccess: settle,
  });

  const count = (s: keyof ListDetail["counts"]) => list.counts[s] ?? 0;
  const toPrepare = count("new") + count("failed");
  const prepared =
    list.total - count("new") - count("preparing") - count("skipped");
  const mailbox = overview.mailboxes.find((m) => m.id === list.mailbox_id);
  const problem = (change.error ?? act.error) as Error | null;

  return (
    <div className="space-y-2">
      <Panel className="flex flex-wrap items-center gap-2 p-2">
        <Select
          value={list.base_resume_id ?? ""}
          onValueChange={(id) => change.mutate({ base_resume_id: id })}
        >
          <SelectTrigger aria-label="Resume to send" className="w-60">
            <SelectValue placeholder="Choose the resume to send" />
          </SelectTrigger>
          <SelectContent>
            {overview.resumes.map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.display_name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {overview.mailboxes.length === 0 ? (
          <Button asChild variant="outline">
            <Link href="/remote/email?tab=mailboxes">
              <MailPlus />
              Add a mailbox
            </Link>
          </Button>
        ) : (
          <Select
            value={list.mailbox_id ?? ""}
            onValueChange={(id) => change.mutate({ mailbox_id: id })}
          >
            <SelectTrigger
              aria-label="Send from"
              className={cn(
                "w-56",
                mailbox?.problem && "border-warning text-warning",
              )}
              title={mailbox?.problem || undefined}
            >
              <SelectValue placeholder="Send from…" />
            </SelectTrigger>
            <SelectContent>
              {overview.mailboxes.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Input
          aria-label="Your angle"
          value={angle}
          placeholder="Your angle, e.g. open to senior platform roles, remote"
          className="min-w-52 flex-1"
          onChange={(e) => setAngle(e.target.value)}
          onBlur={() => angle !== list.angle && change.mutate({ angle })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />

        <div className="ml-auto flex items-center gap-2">
          {list.is_preparing ? (
            <>
              <span className="text-muted-foreground flex items-center gap-1.5 text-xs tabular-nums">
                <Spinner className="size-3.5" />
                {prepared}/{list.total - count("skipped")} prepared
              </span>
              <Button
                variant="outline"
                disabled={act.isPending}
                onClick={() => act.mutate("pause")}
              >
                <Pause />
                Pause
              </Button>
            </>
          ) : (
            toPrepare > 0 && (
              <Button
                variant={count("ready") ? "outline" : "brand"}
                disabled={act.isPending || !list.base_resume_id}
                title={
                  list.base_resume_id
                    ? undefined
                    : "Choose the resume to send first"
                }
                onClick={() => act.mutate("prepare")}
              >
                <Play />
                Prepare {toPrepare}
              </Button>
            )
          )}
          {count("queued") > 0 && (
            <Button
              variant="outline"
              disabled={act.isPending}
              onClick={() => act.mutate("hold")}
              title="Take them out of the outbox"
            >
              <Undo2 />
              {count("queued")} in outbox
            </Button>
          )}
          {count("queued") > 0 && (
            <OutboxNote
              mailbox={mailbox}
              retrying={act.isPending}
              onRetry={() => act.mutate("retry")}
            />
          )}
          {count("ready") > 0 && (
            <Button
              variant="brand"
              className="group"
              disabled={act.isPending || !mailbox}
              title={mailbox ? undefined : "Choose the mailbox to send from"}
              onClick={() => act.mutate("send")}
            >
              <Send className="transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              Send {count("ready")} ready
            </Button>
          )}
          <ConfirmDelete
            label={list.name}
            description="The list and its drafts go. Sent emails stay sent, and the fitted resumes stay in your library."
            onDelete={() => outreach.deleteList(list.id)}
            onDeleted={() => {
              void client.invalidateQueries({
                queryKey: OUTREACH_KEY,
                exact: true,
              });
              onDeleted();
            }}
            trigger={
              <Button variant="ghost" size="icon" aria-label="Delete list">
                <Trash2 />
              </Button>
            }
          />
        </div>
      </Panel>
      {problem && <ErrorAlert>{problem.message}</ErrorAlert>}
    </div>
  );
}

/** Why the outbox isn't moving, when it isn't: a held mailbox, no extension, or no webmail tab to send in. */
function OutboxNote({
  mailbox,
  retrying,
  onRetry,
}: {
  mailbox: Mailbox | undefined;
  retrying: boolean;
  onRetry: () => void;
}) {
  const state = useMailState();
  if (mailbox?.problem) {
    return (
      <span className="text-warning flex min-w-0 items-center gap-1.5 text-xs">
        <CircleAlert className="size-3.5 shrink-0" />
        <span className="max-w-80 truncate" title={mailbox.problem}>
          {mailbox.problem}
        </span>
        <Button
          size="xs"
          variant="outline"
          disabled={retrying}
          onClick={onRetry}
        >
          <RotateCw />
          Try again
        </Button>
      </span>
    );
  }
  if (!state) return null;
  if (state.extension === "ready")
    return mailbox ? (
      <TabNote mailbox={mailbox} tabs={state.tabs} className="text-xs" />
    ) : null;
  return (
    <span className="text-warning flex items-center gap-1.5 text-xs">
      <Puzzle className="size-3.5 shrink-0" />
      {state.extension === "absent"
        ? "Waiting for the PhoeniX extension in your browser"
        : "Sign in to the PhoeniX extension to send"}
    </span>
  );
}
