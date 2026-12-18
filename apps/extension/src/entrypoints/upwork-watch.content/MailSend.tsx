import { Check, CircleAlert, Clock, LoaderCircle, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ago } from "./time";
import { NO_NAME, type Recipient, type useMail } from "./useMail";
import type { SentEmail, Writing } from "./useWriter";

/** Loose on purpose: the server checks each address properly. */
const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const isAddress = (text: string) => ADDRESS.test(text);
/** What was typed or pasted, an address a piece ("Jane <jane@acme.com>" too). */
const addressesIn = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((part) => part.replace(/^<|>$/g, "").toLowerCase())
    .filter(Boolean);
// The server's cap on one send.
const MOST = 25;

const LABEL: Record<Recipient["status"], string> = {
  verified: "Verified",
  likely: "Likely",
  seen: "Published",
  unconfirmed: "Unconfirmed",
};

const WEBMAIL = { gmail: "Gmail", outlook: "Outlook", office: "Outlook" };

const waiting = (r: Recipient | undefined) =>
  r?.last?.status === "queued" || r?.last?.status === "sending";

/**
 * Sending the email the card wrote: the mailbox it goes from, who it goes to
 * (typed, or ticked from what the finders found for the client), and Send.
 * Then each email's line, as the extension writes and sends it in the
 * mailbox's own webmail tab.
 */
export function MailSend({
  m,
  writing,
  emails,
  portalUrl,
  busy,
  now,
}: {
  m: ReturnType<typeof useMail>;
  writing: Writing | null;
  emails: SentEmail[];
  portalUrl: string;
  /** The writer is writing: nothing goes until it lands. */
  busy: boolean;
  now: number;
}) {
  const [to, setTo] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const [entry, setEntry] = useState("");
  const [stuck, setStuck] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const found = new Map(m.found.map((r) => [r.address, r]));

  // The sure ones not emailed yet start on the To line, until the person changes it.
  useEffect(() => {
    if (touched) return;
    setTo(
      m.found
        .filter(
          (r) => !r.last && (r.status === "verified" || r.status === "seen"),
        )
        .map((r) => r.address),
    );
  }, [m.found, touched]);

  const add = (addresses: string[]) => {
    setTouched(true);
    setTo((now) => [...new Set([...now, ...addresses])]);
  };
  const remove = (address: string) => {
    setTouched(true);
    setTo((now) => now.filter((a) => a !== address));
  };
  /** What was typed becomes chips; what isn't an address stays, marked. */
  const commit = (text = entry) => {
    const parts = addressesIn(text);
    add(parts.filter(isAddress));
    const left = parts.filter((p) => !isAddress(p));
    setEntry(left.join(" "));
    setStuck(left.length > 0);
  };

  const typing = addressesIn(entry);
  // An address still being typed goes too, once it is whole.
  const going = [...new Set([...to, ...typing.filter(isAddress)])];
  const unfinished = typing.some((p) => !isAddress(p));
  const why = busy
    ? "Wait for the writer to finish"
    : !m.sender
      ? "Pick the mailbox it goes from"
      : unfinished
        ? "Finish or fix the address you typed"
        : !going.length
          ? "Type or tick who it goes to"
          : going.length > MOST
            ? `${MOST} addresses at most in one go`
            : !writing?.subject.trim() || !writing.body.trim()
              ? "Write the subject and the email"
              : undefined;

  const go = async () => {
    const sent = await m.send(
      going.map((address) => ({
        address,
        name: found.get(address)?.name ?? "",
      })),
    );
    if (sent) {
      setTo([]);
      setEntry("");
    }
  };

  return (
    <div className="ms">
      <div className="ms-line">
        <span className="ms-label">From</span>
        {m.mailboxes === null ? (
          <span className="ms-dim">Loading your mailboxes…</span>
        ) : m.mailboxes.length ? (
          <select
            aria-label="From"
            value={m.senderId}
            onChange={(e) => void m.chooseSender(e.target.value)}
            disabled={busy || m.sending}
          >
            {!m.senderId && (
              <option value="">Pick the mailbox it goes from</option>
            )}
            {m.mailboxes.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name ? `${b.name} · ${b.email}` : b.email}
              </option>
            ))}
          </select>
        ) : (
          <a
            className="link"
            href={`${portalUrl}/freelancing/email`}
            target="_blank"
            rel="noreferrer"
          >
            Add a mailbox in PhoeniX
          </a>
        )}
      </div>
      {m.sender?.name && writing?.body.includes(NO_NAME) && (
        <p className="ms-note">
          Signed as {m.sender.name} in place of {NO_NAME} when it goes.
        </p>
      )}
      {m.sender && !m.sender.name && (
        <p className="ms-note" data-tone="warn">
          This mailbox has no name yet, and the email is signed with it.{" "}
          <a
            className="link"
            href={`${portalUrl}/freelancing/email`}
            target="_blank"
            rel="noreferrer"
          >
            Add it in PhoeniX
          </a>
        </p>
      )}
      {m.sender?.problem && (
        <p className="ms-note" data-tone="warn">
          {m.sender.problem}
        </p>
      )}

      <div className="ms-line">
        <label className="ms-label" htmlFor="ms-to">
          To
        </label>
        <div
          className="ms-to"
          data-stuck={stuck}
          onClick={() => input.current?.focus()}
        >
          {to.map((address) => {
            const r = found.get(address);
            return (
              <span
                key={address}
                className="ms-chip"
                title={
                  r ? `${r.name ? `${r.name}, ` : ""}${r.role}` : "Typed by you"
                }
              >
                <span>{address}</span>
                <button
                  type="button"
                  aria-label={`Take ${address} off`}
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(address);
                  }}
                >
                  <X />
                </button>
              </span>
            );
          })}
          <input
            ref={input}
            id="ms-to"
            type="text"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            value={entry}
            aria-invalid={stuck || undefined}
            placeholder={to.length ? "" : "Type an address"}
            onChange={(e) => {
              const text = e.target.value;
              if (/[\s,;]/.test(text)) commit(text);
              else {
                setEntry(text);
                setStuck(false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && entry.trim()) {
                e.preventDefault();
                commit();
              } else if (e.key === "Backspace" && !entry && to.length) {
                remove(to[to.length - 1]!);
              }
            }}
            onBlur={() => entry.trim() && commit()}
          />
        </div>
      </div>
      {stuck && (
        <p className="ms-note" data-tone="bad">
          &ldquo;{entry}&rdquo; is not an email address
        </p>
      )}

      {m.found.length > 0 && (
        <ul className="ms-found" aria-label="Found for this client">
          {m.found.map((r) => (
            <li key={r.address}>
              <label className="ms-pick" data-busy={waiting(r)}>
                <input
                  type="checkbox"
                  checked={to.includes(r.address) && !waiting(r)}
                  disabled={waiting(r)}
                  onChange={(e) =>
                    e.target.checked ? add([r.address]) : remove(r.address)
                  }
                />
                <span
                  className="ms-addr"
                  title={`${r.name ? `${r.name}, ` : ""}${r.role}`}
                >
                  {r.address}
                </span>
                <span
                  className="ms-tag"
                  data-status={r.status}
                  title={r.source}
                >
                  {waiting(r) ? "In outbox" : LABEL[r.status]}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        className="go"
        disabled={Boolean(why) || m.sending}
        title={why ?? "Each address gets its own email"}
        onClick={() => void go()}
      >
        {m.sending ? <LoaderCircle className="spin" /> : <Send />}
        {going.length > 1 ? `Send to ${going.length}` : "Send"}
      </button>
      {m.error && <p className="row-error">{m.error}</p>}

      {emails.length > 0 && (
        <ul className="ms-sent" aria-label="Sent">
          {[...emails].reverse().map((e) => (
            <SentLine
              key={e.id}
              email={e}
              now={now}
              webmail={m.sender ? WEBMAIL[m.sender.provider] : "webmail"}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One email's line: on its way, sent, or why it didn't go. */
function SentLine({
  email: e,
  now,
  webmail,
}: {
  email: SentEmail;
  now: number;
  webmail: string;
}) {
  const [Icon, tone, text] =
    e.status === "sent"
      ? [Check, "ok", `Sent ${ago(Date.parse(e.sent_at ?? e.created_at), now)}`]
      : e.status === "sending"
        ? [LoaderCircle, "go", `Writing it in your ${webmail} tab…`]
        : e.status === "queued"
          ? [
              Clock,
              "wait",
              e.problem || `Waiting its turn in your ${webmail} tab`,
            ]
          : [CircleAlert, "bad", e.problem || "It didn't go."];
  return (
    <li className="ms-sent-line" data-tone={tone}>
      <Icon className={e.status === "sending" ? "spin" : undefined} />
      <span className="ms-addr" title={e.to_email}>
        {e.to_email}
      </span>
      <span className="ms-state" title={text}>
        {text}
      </span>
    </li>
  );
}
