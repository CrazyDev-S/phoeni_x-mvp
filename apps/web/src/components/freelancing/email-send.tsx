"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Puzzle, RotateCw, Send, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { ErrorAlert } from "@/components/error-alert";
import { Panel, PanelHead } from "@/components/panel";
import { TabNote } from "@/components/shared/email/mailboxes";
import {
  SenderSelect,
  defaultSender,
  rememberSender,
} from "@/components/shared/email/sender-select";
import {
  ToField,
  addressesIn,
  hasSeparator,
  isAddress,
} from "@/components/shared/email/to-field";
import { useMailState } from "@/components/shared/email/use-mail-state";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { timeAgo, type Proposal } from "@/lib/freelancing";
import {
  type Mailbox,
  MAIL_KEY,
  NO_NAME,
  type Recipient,
  type RecipientStatus,
  type SentEmail,
  mail,
  recipientsKey,
  webmailApp,
} from "@/lib/mail";
import { cn } from "@/lib/utils";

const TAG: Record<RecipientStatus, string> = {
  verified: "Verified",
  likely: "Likely",
  seen: "Published",
  unconfirmed: "Unconfirmed",
};

/**
 * Sending an email proposal to the posting's client: from one of the user's
 * accounts (whose name signs it), to the addresses they type or pick from what
 * was found on Upwork. The extension writes it in that account's own webmail
 * tab; each send shows here, as it goes, for good.
 */
export function EmailSend({
  proposal,
  senderId,
  onSender,
  writable,
  unsigned,
  beforeSend,
}: {
  proposal: Proposal;
  /** The account picked on the page, saved with the email; else the one last picked here. */
  senderId: string | null;
  onSender: (next: Mailbox, previous: Mailbox | null) => void;
  /** Whether there is a subject and a body to send. */
  writable: boolean;
  /** The body still signs off as [Your name]: the sender's name goes there as it is sent. */
  unsigned: boolean;
  /** Saves the editor's writing, signed by `sender`: what is stored is what goes. */
  beforeSend: (sender: Mailbox) => Promise<unknown>;
}) {
  const client = useQueryClient();
  const mailboxes = useQuery({ queryKey: MAIL_KEY, queryFn: mail.mailboxes });
  const found = useQuery({
    queryKey: recipientsKey(proposal.job_id),
    queryFn: () => mail.recipients(proposal.job_id),
  });
  const state = useMailState();
  const [to, setTo] = useState<string[]>([]);
  const [entry, setEntry] = useState("");
  const [stuck, setStuck] = useState(false);

  const accounts = mailboxes.data ?? [];
  const sender =
    accounts.find((m) => m.id === senderId) ?? defaultSender(accounts);
  const byAddress = new Map((found.data ?? []).map((r) => [r.address, r]));
  const waiting = new Set(
    proposal.emails
      .filter((e) => e.status === "queued" || e.status === "sending")
      .map((e) => e.to_email),
  );

  const commit = (text: string) => {
    const words = addressesIn(text);
    const good = words.filter(isAddress);
    const bad = words.filter((w) => !isAddress(w));
    setTo((list) => [...new Set([...list, ...good])]);
    setEntry(bad.join(" "));
    setStuck(bad.length > 0);
  };
  const toggle = (address: string) =>
    setTo((list) =>
      list.includes(address)
        ? list.filter((a) => a !== address)
        : [...list, address],
    );

  const refresh = () => {
    void client.invalidateQueries({
      queryKey: ["freelancing", "proposal", proposal.id],
    });
    void client.invalidateQueries({ queryKey: MAIL_KEY });
  };
  const send = useMutation({
    mutationFn: async () => {
      await beforeSend(sender!);
      return mail.send({
        proposal_id: proposal.id,
        mailbox_id: sender!.id,
        recipients: to.map((address) => ({
          address,
          name: byAddress.get(address)?.name ?? "",
        })),
      });
    },
    onSuccess: ({ queued, skipped }) => {
      setTo([]);
      refresh();
      if (queued.length)
        toast.success(
          `Sending to ${queued.length === 1 ? queued[0]!.to_email : `${queued.length} addresses`}`,
          {
            description: `Written in your ${sender ? webmailApp(sender.provider) : "webmail"} tab, as you would by hand.`,
          },
        );
      if (skipped.length)
        toast.info(`Already on its way to ${skipped.join(", ")}`);
    },
  });

  const blocked = !sender
    ? "Pick the account it goes from"
    : !writable
      ? "Write the subject and the email first"
      : !to.length
        ? "Add who it goes to"
        : stuck
          ? "One address isn't right"
          : to.some((a) => waiting.has(a))
            ? "It is already on its way to one of them"
            : "";
  const newest = [...proposal.emails].reverse();

  return (
    <Panel>
      <PanelHead title="Send" count={proposal.emails.length || undefined} />
      <div className="space-y-2.5 px-3 py-2.5">
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label htmlFor="send-from" className="text-xs font-medium">
              From
            </label>
            <Link
              href="/freelancing/email"
              className="text-muted-foreground hover:text-foreground text-xs underline-offset-2 hover:underline"
            >
              Accounts
            </Link>
          </div>
          {mailboxes.isSuccess && !accounts.length ? (
            <p className="text-muted-foreground text-xs">
              No email account yet.{" "}
              <Link
                href="/freelancing/email"
                className="text-foreground underline underline-offset-2"
              >
                Register one
              </Link>{" "}
              to send from here.
            </p>
          ) : (
            <SenderSelect
              id="send-from"
              mailboxes={accounts}
              value={sender?.id ?? null}
              onChange={(box) => {
                rememberSender(box);
                onSender(box, sender);
              }}
            />
          )}
          {sender?.name && unsigned && (
            <p className="text-muted-foreground text-xs">
              Signed as {sender.name} in place of {NO_NAME} when it goes.
            </p>
          )}
          {sender && !sender.name && (
            <p className="text-warning text-xs">
              This account has no sender&apos;s name to sign with.{" "}
              <Link
                href="/freelancing/email"
                className="underline underline-offset-2"
              >
                Add it
              </Link>
            </p>
          )}
          {sender?.problem && (
            <p className="text-warning text-xs">Held: {sender.problem}</p>
          )}
          {sender && !sender.problem && state?.extension === "ready" && (
            <TabNote mailbox={sender} tabs={state.tabs} className="text-xs" />
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="send-to" className="text-xs font-medium">
            To
          </label>
          <ToField
            id="send-to"
            to={to}
            entry={entry}
            stuck={stuck}
            found={byAddress}
            onEntry={(text) => {
              setStuck(false);
              if (hasSeparator(text)) commit(text);
              else setEntry(text);
            }}
            onCommit={() => commit(entry)}
            onRemove={(address) =>
              setTo((list) => list.filter((a) => a !== address))
            }
          />
        </div>

        {(found.data?.length ?? 0) > 0 && (
          <div className="space-y-1">
            <p className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
              Found on Upwork
            </p>
            <ul className="space-y-0.5">
              {found.data!.map((r) => (
                <FoundLine
                  key={r.address}
                  recipient={r}
                  picked={to.includes(r.address)}
                  onWay={waiting.has(r.address)}
                  onToggle={() => toggle(r.address)}
                />
              ))}
            </ul>
          </div>
        )}

        {state && state.extension !== "ready" && (
          <p className="text-warning flex items-start gap-1.5 text-xs">
            <Puzzle className="mt-px size-3.5 shrink-0" />
            {state.extension === "absent"
              ? "The PhoeniX extension writes it in your webmail, and it isn't running in this browser: it waits for it."
              : "Sign in to the PhoeniX extension: it waits until then."}
          </p>
        )}

        {send.error && <ErrorAlert>{(send.error as Error).message}</ErrorAlert>}

        <Button
          variant="brand"
          className="w-full"
          disabled={Boolean(blocked) || send.isPending}
          title={blocked || undefined}
          onClick={() => send.mutate()}
        >
          {send.isPending ? <Spinner /> : <Send />}
          {to.length > 1 ? `Send to ${to.length}` : "Send"}
        </Button>
        {blocked && to.length > 0 && (
          <p className="text-muted-foreground text-center text-xs">{blocked}</p>
        )}
      </div>

      {newest.length > 0 && (
        <ul className="divide-y border-t">
          {newest.map((e) => (
            <SentLine
              key={e.id}
              email={e}
              app={webmailApp(
                accounts.find((m) => m.id === e.mailbox_id)?.provider ??
                  "gmail",
              )}
              onChanged={refresh}
            />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function FoundLine({
  recipient: r,
  picked,
  onWay,
  onToggle,
}: {
  recipient: Recipient;
  picked: boolean;
  onWay: boolean;
  onToggle: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        disabled={onWay}
        onClick={onToggle}
        aria-pressed={picked}
        title={[r.name, r.role, r.source].filter(Boolean).join(" · ")}
        className={cn(
          "hover:bg-muted flex w-full min-w-0 items-center gap-2 rounded px-1 py-1 text-left text-xs transition-colors disabled:opacity-60",
          picked && "bg-brand/8",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "grid size-3.5 shrink-0 place-items-center rounded-[4px] border",
            picked
              ? "border-brand bg-brand text-white"
              : "border-muted-foreground/40",
          )}
        >
          {picked && <Check className="size-2.5" strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{r.address}</span>
          {r.name && <span className="text-muted-foreground"> · {r.name}</span>}
        </span>
        <span
          className={cn(
            "shrink-0 text-[10.5px] font-semibold",
            r.status === "verified" || r.status === "seen"
              ? "text-success"
              : r.status === "likely"
                ? "text-warning"
                : "text-muted-foreground",
          )}
        >
          {onWay
            ? "On its way"
            : r.last?.status === "sent"
              ? `Emailed ${timeAgo(r.last.at)}`
              : TAG[r.status]}
        </span>
      </button>
    </li>
  );
}

function SentLine({
  email: e,
  app,
  onChanged,
}: {
  email: SentEmail;
  app: string;
  onChanged: () => void;
}) {
  const retry = useMutation({
    mutationFn: () => mail.retry(e.id),
    onSuccess: onChanged,
  });
  const cancel = useMutation({
    mutationFn: () => mail.cancel(e.id),
    onSuccess: onChanged,
  });
  const later = e.send_after && new Date(e.send_after) > new Date();
  const [tone, text] =
    e.status === "sent"
      ? ["text-success", `Sent ${timeAgo(e.sent_at)}`]
      : e.status === "sending"
        ? ["text-brand", `Writing it in your ${app} tab…`]
        : e.status === "queued"
          ? [
              "text-muted-foreground",
              later
                ? `Waits until ${new Date(e.send_after!).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}: the account's daily limit`
                : `Waiting for your ${app} tab`,
            ]
          : ["text-destructive", e.problem || "Not sent"];

  return (
    <li className="flex items-start gap-2 px-3 py-2 text-xs">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{e.to_email}</p>
        <p className={cn("line-clamp-2", tone)}>
          {e.status === "sending" && (
            <Spinner className="mr-1 inline size-3 align-[-2px]" />
          )}
          {text}
        </p>
        {e.from_email && (
          <p className="text-muted-foreground truncate">From {e.from_email}</p>
        )}
      </div>
      {e.status === "failed" && (
        <Button
          size="xs"
          variant="ghost"
          disabled={retry.isPending}
          onClick={() => retry.mutate()}
        >
          <RotateCw />
          Retry
        </Button>
      )}
      {e.status === "queued" && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Don't send to ${e.to_email}`}
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
          className="hover:text-destructive"
        >
          <X />
        </Button>
      )}
    </li>
  );
}
