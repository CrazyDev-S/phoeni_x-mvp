"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, RotateCw, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { ConfirmDelete } from "@/components/confirm-delete";
import { Panel, PanelHead } from "@/components/panel";
import { MailboxEditor } from "@/components/shared/email/mailbox-editor";
import { type Tone, StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { timeAgo } from "@/lib/freelancing";
import {
  type Mailbox,
  type MailboxSeen,
  MAIL_KEY,
  type Provider,
  mail,
  testing,
  webmailApp,
  webmailLabel,
} from "@/lib/mail";
import { cn } from "@/lib/utils";

/**
 * The user's registered email accounts: each connected (its webmail open and
 * signed in, in a browser with the PhoeniX extension) and tested, with how it
 * stands right now in whichever browser has it.
 */
export function Mailboxes({ mailboxes }: { mailboxes: Mailbox[] }) {
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <Panel>
      <PanelHead title="Registered" count={mailboxes.length || undefined} />
      {mailboxes.length === 0 ? (
        <p className="text-muted-foreground px-3 py-3 text-xs">
          No account is registered yet. Register one of those open in your
          browsers, and PhoeniX sends from it in its own tab.
        </p>
      ) : (
        <ul className="divide-y">
          {mailboxes.map((m) => (
            <MailboxRow
              key={m.id}
              mailbox={m}
              editing={editing === m.id}
              onEdit={(on) => setEditing(on ? m.id : null)}
            />
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Gmail's red, Outlook's blue: which webmail sends, at a glance. */
export function WebmailMark({ provider }: { provider: Provider }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-md text-xs font-bold text-white",
        provider === "gmail" ? "bg-[#ea4335]" : "bg-[#0a64c8]",
      )}
    >
      {provider === "gmail" ? "G" : "O"}
    </span>
  );
}

export const SEEN: Record<MailboxSeen["state"], [Tone, string]> = {
  ready: ["ok", "Ready"],
  asleep: ["neutral", "Resting"],
  "no-tab": ["neutral", "Not open"],
  offline: ["neutral", "No browser"],
  "signed-out": ["warn", "Signed out"],
  changed: ["warn", "Can't read the page"],
};

/** How the account stands right now, as the browser that has it best reports. */
export function standing(mailbox: Mailbox): {
  tone: Tone;
  label: string;
  detail: string;
} {
  if (!mailbox.seen)
    return {
      tone: "neutral",
      label: "Not checked yet",
      detail: `No browser with the PhoeniX extension has said what it has open yet. Open ${webmailApp(mailbox.provider)} as ${mailbox.email} in one.`,
    };
  const [tone, label] = SEEN[mailbox.seen.state];
  return { tone, label, detail: mailbox.seen.detail };
}

export const ago = (iso: string) =>
  Date.now() - Date.parse(iso) < 60_000 ? "just now" : timeAgo(iso);

/** Whether the account can send right now, and from which browser; else what it waits for. */
export function SenderNote({
  mailbox,
  className,
}: {
  mailbox: Mailbox;
  className?: string;
}) {
  const look = standing(mailbox);
  return look.tone === "ok" ? (
    <span
      className={cn("text-success inline-flex items-center gap-1", className)}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      Ready in {mailbox.seen!.where}
    </span>
  ) : (
    <span
      className={cn(
        "text-warning inline-flex min-w-0 items-center gap-1",
        className,
      )}
      title={look.detail}
    >
      <span
        className="size-1.5 shrink-0 rounded-full border border-current"
        aria-hidden
      />
      <span className="truncate">Emails wait: {look.detail || look.label}</span>
    </span>
  );
}

function MailboxRow({
  mailbox,
  editing,
  onEdit,
}: {
  mailbox: Mailbox;
  editing: boolean;
  onEdit: (on: boolean) => void;
}) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: MAIL_KEY });
  const put = (box: Mailbox) =>
    client.setQueryData<Mailbox[]>(MAIL_KEY, (list) =>
      list?.map((m) => (m.id === box.id ? box : m)),
    );
  const test = useMutation({
    mutationFn: () => mail.testMailbox(mailbox.id),
    onSuccess: put,
    onError: (error) => toast.error((error as Error).message),
  });
  const resume = useMutation({
    mutationFn: () => mail.resumeMailbox(mailbox.id),
    onSuccess: () => void refresh(),
  });

  // The test goes from another browser, maybe: its outcome shows when it comes back.
  const pending = testing(mailbox);
  const was = useRef(pending);
  useEffect(() => {
    const done = mailbox.test?.state === "done" ? mailbox.test : null;
    if (was.current && done) {
      if (done.sent)
        toast.success(`Test email sent to ${mailbox.email}`, {
          description: `It went from ${done.where}. Look for it in its inbox.`,
        });
      else toast.error(done.problem || "The test email didn't go.");
    }
    was.current = pending;
  }, [pending, mailbox.test, mailbox.email]);

  const look = standing(mailbox);
  const ready = look.tone === "ok";
  const tested = Boolean(mailbox.verified_at);

  return (
    <li className={cn("px-3 py-2.5", editing && "bg-muted/40")}>
      <div className="flex items-start gap-3">
        <WebmailMark provider={mailbox.provider} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
            {mailbox.name ? (
              <span className="font-semibold">{mailbox.name}</span>
            ) : (
              <button
                type="button"
                onClick={() => onEdit(true)}
                className="text-warning font-semibold underline-offset-2 hover:underline"
                title="Emails from this account are signed with the sender's name"
              >
                Add the sender&apos;s name
              </button>
            )}
            <span className="text-muted-foreground truncate">
              {mailbox.email}
            </span>
            <StatusBadge tone={look.tone}>{look.label}</StatusBadge>
            {mailbox.problem && <StatusBadge tone="warn">Held</StatusBadge>}
          </p>
          <Steps
            steps={[
              ["Registered", true],
              [
                ready ? `Connected in ${mailbox.seen!.where}` : "Connected",
                ready,
              ],
              [
                tested
                  ? `Tested ${timeAgo(mailbox.verified_at)}`
                  : "Test email sent",
                tested,
              ],
            ]}
          />
          {pending && (
            <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Spinner className="size-3" />
              {mailbox.test!.state === "asked"
                ? `Test waiting for ${mailbox.test!.where}…`
                : `Sending the test in ${mailbox.test!.where}…`}
            </p>
          )}
          {!ready && look.detail && (
            <p
              className={cn(
                "text-xs",
                look.tone === "warn" ? "text-warning" : "text-muted-foreground",
              )}
            >
              {look.detail}
            </p>
          )}
          {mailbox.problem && (
            <p className="text-warning text-xs">
              Held: {mailbox.problem} Its emails wait: test it once that&apos;s
              fixed, or press Try again.
            </p>
          )}
          <p className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
            <span>{webmailLabel(mailbox.provider)}</span>
            <span className="tabular-nums">
              {mailbox.sent_today}/{mailbox.daily_limit} sent in 24h
            </span>
            {mailbox.last_sent_at && (
              <span>Last sent {timeAgo(mailbox.last_sent_at)}</span>
            )}
            {mailbox.seen && (
              <span>
                Checked {ago(mailbox.seen.at)}
                {mailbox.seen.where && ` in ${mailbox.seen.where}`}
              </span>
            )}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {mailbox.problem && (
            <Button
              size="xs"
              variant="outline"
              disabled={resume.isPending}
              onClick={() => resume.mutate()}
              title="Fixed it (signed in again, say): its emails go again"
            >
              <RotateCw />
              Try again
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            disabled={test.isPending || pending}
            onClick={() => test.mutate()}
            title="Send this account a test email, written and sent in its own tab, in the browser that has it open"
          >
            {test.isPending || pending ? <Spinner /> : <Send />}
            {test.isPending || pending ? "Testing…" : "Test"}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onEdit(!editing)}
            aria-label="Edit"
            aria-pressed={editing}
          >
            <Pencil />
          </Button>
          <ConfirmDelete
            label={mailbox.email}
            description="Emails still waiting to go from it are marked failed, to send again from another account. What it sent stays on its proposals and lists."
            onDelete={() => mail.removeMailbox(mailbox.id)}
            onDeleted={() => void refresh()}
            trigger={
              <Button
                size="xs"
                variant="ghost"
                aria-label="Remove"
                className="hover:text-destructive"
              >
                <Trash2 />
              </Button>
            }
          />
        </div>
      </div>
      {editing && (
        <div className="mt-2.5 pl-10">
          <MailboxEditor target={{ mailbox }} onDone={() => onEdit(false)} />
        </div>
      )}
    </li>
  );
}

/** Setting an account up: each step done or still to do. */
function Steps({ steps }: { steps: [string, boolean][] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
      {steps.map(([label, done], i) => (
        <li key={i} className="flex items-center gap-1.5">
          {i > 0 && <span className="bg-border h-px w-3" aria-hidden />}
          <span
            className={cn(
              "grid size-3.5 place-items-center rounded-full",
              done
                ? "bg-success text-white"
                : "border-muted-foreground/40 border",
            )}
            aria-hidden
          >
            {done && <Check className="size-2.5" strokeWidth={3} />}
          </span>
          <span className={done ? "text-foreground" : "text-muted-foreground"}>
            {label}
          </span>
          <span className="sr-only">{done ? "done" : "to do"}</span>
        </li>
      ))}
    </ol>
  );
}
