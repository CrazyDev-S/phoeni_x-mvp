import { useCallback, useEffect, useState } from "react";

import { relay } from "@/lib/api-relay";

import type { useWriter } from "./useWriter";

const MAIL = "/api/v1/shared/email";
// The sender last picked, for the next email.
const SENDER_KEY = "phoenix:mail-sender";
// How often the card looks again while an email is on its way.
const WATCH_MS = 4_000;
// The writer's sign-off when it knows no name.
export const NO_NAME = "[Your name]";

/** The body signed by `to`: where `from` last appears (the sign-off), else the writer's [Your name]. */
function resign(body: string, from: string | undefined, to: string): string {
  for (const old of [from, NO_NAME]) {
    if (!old || old === to) continue;
    const at = body.lastIndexOf(old);
    if (at >= 0) return body.slice(0, at) + to + body.slice(at + old.length);
  }
  return body;
}

export interface Mailbox {
  id: string;
  name: string;
  email: string;
  provider: "gmail" | "outlook" | "office";
  /** Why it is held: the extension couldn't send from it. Its emails wait. */
  problem: string;
}

/** An address found for the posting's client. */
export interface Recipient {
  address: string;
  name: string;
  role: string;
  status: "verified" | "likely" | "seen" | "unconfirmed";
  source: string;
  last: { status: "queued" | "sending" | "sent" | "failed"; at: string } | null;
}

type Writer = ReturnType<typeof useWriter>;

/**
 * Sending the email from the card: the mailbox it goes from, the addresses
 * found for the client, and Send. What is sent is the email as stored, so hand
 * edits are saved first. The extension then writes it in the mailbox's own
 * webmail tab, as the person would.
 */
export function useMail(jobId: string, w: Writer) {
  const email = w.kind === "email";
  const [mailboxes, setMailboxes] = useState<Mailbox[] | null>(null);
  const [senderId, setSenderId] = useState("");
  const [found, setFound] = useState<Recipient[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!email || mailboxes) return;
    void relay<Mailbox[]>(MAIL)
      .then(setMailboxes)
      .catch(() => setMailboxes([]));
  }, [email, mailboxes]);

  const loadFound = useCallback(
    () =>
      relay<Recipient[]>(`${MAIL}/recipients/${jobId}`)
        .then(setFound)
        .catch(() => setFound([])),
    [jobId],
  );
  useEffect(() => {
    if (email) void loadFound();
  }, [email, loadFound]);

  // The email's own sender, else the last one picked, else the only mailbox there is.
  const proposalId = w.proposal?.id;
  const ownSender = w.proposal?.mailbox_id ?? null;
  useEffect(() => {
    if (!mailboxes) return;
    const known = (id: string | null | undefined) =>
      id && mailboxes.some((m) => m.id === id) ? id : null;
    void chrome.storage.local.get(SENDER_KEY).then((stored) => {
      setSenderId(
        known(ownSender) ??
          known(stored[SENDER_KEY] as string | undefined) ??
          (mailboxes.length === 1 ? mailboxes[0]!.id : ""),
      );
    });
  }, [mailboxes, proposalId, ownSender]);

  const sender = mailboxes?.find((m) => m.id === senderId) ?? null;

  /** A new sender: kept on the email, and the sign-off follows it. */
  async function chooseSender(id: string) {
    const was = sender;
    const now = mailboxes?.find((m) => m.id === id) ?? null;
    setSenderId(id);
    void chrome.storage.local.set({ [SENDER_KEY]: id });
    if (w.edit && now?.name) {
      const body = resign(w.edit.body, was?.name, now.name);
      if (body !== w.edit.body) w.setEdit({ ...w.edit, body });
    }
    if (w.proposal)
      await w.patch({ mailbox_id: id || null }).catch(() => undefined);
  }

  /** The email as it stands, saved, then one email to each address. */
  async function send(to: { address: string; name: string }[]) {
    if (!w.proposal || !senderId || !to.length) return false;
    setSending(true);
    setError(null);
    try {
      // Signed by its sender before it goes, never as [Your name].
      await w.save(
        w.edit && sender?.name
          ? { body: resign(w.edit.body, undefined, sender.name) }
          : undefined,
      );
      await relay(`${MAIL}/send`, {
        method: "POST",
        body: JSON.stringify({
          proposal_id: w.proposal.id,
          mailbox_id: senderId,
          recipients: to,
        }),
      });
      // The background sends now rather than at its next round.
      void chrome.runtime
        .sendMessage({ type: "mail:send" })
        .catch(() => undefined);
      await Promise.all([w.refresh(), loadFound()]);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send the email.");
      return false;
    } finally {
      setSending(false);
    }
  }

  // While an email is on its way, its line keeps up.
  const moving = (w.proposal?.emails ?? []).some(
    (e) => e.status === "queued" || e.status === "sending",
  );
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void w.refresh(), WATCH_MS);
    return () => clearInterval(timer);
    // w.refresh reads the proposal it is given; the interval only needs to run while moving.
  }, [moving, proposalId]);

  return {
    mailboxes,
    sender,
    senderId,
    chooseSender,
    found,
    sending,
    error,
    send,
  };
}
