"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ExternalLink,
  Pencil,
  RefreshCw,
  RotateCw,
  Send,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDelete } from "@/components/confirm-delete";
import { Panel, PanelHead } from "@/components/panel";
import { MailboxEditor } from "@/components/shared/email/mailbox-editor";
import { type Tone, StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { timeAgo } from "@/lib/freelancing";
import {
  type ExtensionState,
  type MailTab,
  type MailboxCheck,
  testMailbox,
} from "@/lib/extension-bridge";
import {
  type Mailbox,
  MAIL_KEY,
  type Provider,
  hasTab,
  mail,
  webmailApp,
  webmailLabel,
  webmailUrl,
} from "@/lib/mail";
import { cn } from "@/lib/utils";

/**
 * The user's email accounts: each registered, connected (its webmail open and
 * signed in, in this browser), and tested, with how it stands right now as the
 * extension reads its tab.
 */
export function Mailboxes({
  mailboxes,
  extension,
  checks,
  checking,
  onCheck,
  adding,
  onAdding,
}: {
  mailboxes: Mailbox[];
  extension: ExtensionState | undefined;
  /** By mailbox id; null when the extension can't say, undefined while it is asked. */
  checks: Record<string, MailboxCheck> | null | undefined;
  checking: boolean;
  onCheck: () => void;
  adding: boolean;
  onAdding: (adding: boolean) => void;
}) {
  const [editing, setEditing] = useState<Mailbox | null>(null);
  const editor = adding || editing !== null;

  return (
    <Panel>
      <PanelHead title="Accounts" count={mailboxes.length || undefined} />
      {mailboxes.length > 0 && (
        <ul className="divide-y">
          {mailboxes.map((m) => (
            <MailboxRow
              key={m.id}
              mailbox={m}
              extension={extension}
              check={checks?.[m.id]}
              checking={checking}
              onCheck={onCheck}
              onEdit={() => {
                onAdding(false);
                setEditing(m);
              }}
            />
          ))}
        </ul>
      )}
      {editor && (
        <div className={cn("p-3", mailboxes.length > 0 && "border-t")}>
          <MailboxEditor
            key={editing?.id ?? "new"}
            editing={editing}
            onDone={() => {
              setEditing(null);
              onAdding(false);
            }}
          />
        </div>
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

/** Whether the mailbox can send right now: its tab is open in this browser, or it waits for one. */
export function TabNote({
  mailbox,
  tabs,
  className,
}: {
  mailbox: Mailbox;
  tabs: MailTab[] | null;
  className?: string;
}) {
  if (!tabs) return null;
  const app = webmailApp(mailbox.provider);
  return hasTab(mailbox, tabs) ? (
    <span
      className={cn("text-success inline-flex items-center gap-1", className)}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {app} open here
    </span>
  ) : (
    <span
      className={cn("text-warning inline-flex items-center gap-1", className)}
      title={`Emails are written and sent in your own ${app} tab. They wait until one is open.`}
    >
      <span
        className="size-1.5 rounded-full border border-current"
        aria-hidden
      />
      Open {app}
      {mailbox.provider === "gmail" ? ` as ${mailbox.email}` : ""} to send
    </span>
  );
}

interface Look {
  tone: Tone;
  label: string;
  detail: string;
}

/** How the account stands: held by a failed send, else what the extension read in its tab. */
function lookOf(
  mailbox: Mailbox,
  extension: ExtensionState | undefined,
  check: MailboxCheck | undefined,
): Look {
  if (mailbox.problem)
    return { tone: "warn", label: "Held", detail: mailbox.problem };
  if (extension === "absent")
    return {
      tone: "neutral",
      label: "Not checked",
      detail: "The PhoeniX extension isn't running in this browser.",
    };
  if (extension === "signed-out")
    return {
      tone: "neutral",
      label: "Not checked",
      detail: "Sign in to the PhoeniX extension to check it.",
    };
  if (!check) return { tone: "neutral", label: "Checking", detail: "" };
  const label: Record<MailboxCheck["state"], [Tone, string]> = {
    ready: ["ok", "Ready"],
    "no-tab": ["neutral", "Not open"],
    asleep: ["neutral", "Resting"],
    "other-account": ["warn", "Other account"],
    "signed-out": ["warn", "Signed out"],
    changed: ["warn", "Can't read the page"],
  };
  const [tone, text] = label[check.state];
  return { tone, label: text, detail: check.detail };
}

function MailboxRow({
  mailbox,
  extension,
  check,
  checking,
  onCheck,
  onEdit,
}: {
  mailbox: Mailbox;
  extension: ExtensionState | undefined;
  check: MailboxCheck | undefined;
  checking: boolean;
  onCheck: () => void;
  onEdit: () => void;
}) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: MAIL_KEY });
  const app = webmailApp(mailbox.provider);
  const ready = extension === "ready";
  const test = useMutation({
    mutationFn: () => testMailbox(mailbox),
    onSuccess: (outcome) => {
      void refresh();
      onCheck();
      if (outcome.kind === "absent")
        toast.error("The PhoeniX extension isn't running in your browser.");
      else if (outcome.kind === "failed")
        toast.error("The extension didn't finish the test.");
      else if (outcome.result.sent)
        toast.success(`Test email sent to ${mailbox.email}`, {
          description: "Look for it in its inbox: it went from its own tab.",
        });
      else toast.error(outcome.result.problem);
    },
  });
  const resume = useMutation({
    mutationFn: () => mail.resumeMailbox(mailbox.id),
    onSuccess: () => {
      void refresh();
      onCheck();
    },
  });
  const look = lookOf(mailbox, extension, check);
  const connected = check?.state === "ready";
  const tested = Boolean(mailbox.verified_at);

  return (
    <li className="flex items-start gap-3 px-3 py-2.5">
      <WebmailMark provider={mailbox.provider} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
          {mailbox.name ? (
            <span className="font-semibold">{mailbox.name}</span>
          ) : (
            <button
              type="button"
              onClick={onEdit}
              className="text-warning font-semibold underline-offset-2 hover:underline"
              title="Emails from this account are signed with the sender's name"
            >
              Add the sender&apos;s name
            </button>
          )}
          <span className="text-muted-foreground truncate">
            {mailbox.email}
          </span>
          <StatusBadge tone={look.tone}>
            {look.label === "Checking" && checking && (
              <Spinner className="size-3" />
            )}
            {look.label}
          </StatusBadge>
        </p>
        <Steps
          steps={[
            ["Registered", true],
            [`${app} open here`, connected],
            [
              tested
                ? `Tested ${timeAgo(mailbox.verified_at)}`
                : "Test email sent",
              tested,
            ],
          ]}
        />
        {look.detail && look.label !== "Ready" && (
          <p
            className={cn(
              "text-xs",
              look.tone === "warn" ? "text-warning" : "text-muted-foreground",
            )}
          >
            {look.detail}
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
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {mailbox.problem ? (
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
        ) : (
          ready &&
          !connected &&
          check && (
            <Button
              asChild
              size="xs"
              variant="outline"
              title={`Open ${app} as ${mailbox.email} in a tab of this browser: emails are written and sent there`}
            >
              <a href={webmailUrl(mailbox)} target="_blank" rel="noreferrer">
                <ExternalLink />
                Open {app}
              </a>
            </Button>
          )
        )}
        {ready && (
          <>
            <Button
              size="xs"
              variant="ghost"
              disabled={checking}
              onClick={onCheck}
              title="Check it again: its tab open, signed in as this account, able to write"
            >
              <RefreshCw className={checking ? "animate-spin" : undefined} />
              Check
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={test.isPending}
              onClick={() => test.mutate()}
              title="Send this account a test email, written and sent in its own tab"
            >
              {test.isPending ? <Spinner /> : <Send />}
              {test.isPending ? "Sending…" : "Test"}
            </Button>
          </>
        )}
        <Button size="xs" variant="ghost" onClick={onEdit} aria-label="Edit">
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
    </li>
  );
}

/** Setting an account up: each step done or still to do. */
function Steps({ steps }: { steps: [string, boolean][] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
      {steps.map(([label, done], i) => (
        <li key={label} className="flex items-center gap-1.5">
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
