/**
 * Email: the user's mailboxes (registered, connected, tested and checked here)
 * and sending an email from them (`/api/v1/shared/email`). The PhoeniX
 * extension writes and sends each email in the user's own webmail tab, as they
 * would by hand. What became of an email shows where it was written: on its
 * proposal, or on its Outreach list.
 */
import { request } from "@/lib/api";
import { type MailTab, sendOutboxNow } from "@/lib/extension-bridge";

export type Provider = "gmail" | "outlook" | "office";
export type OutboxStatus = "queued" | "sending" | "sent" | "failed";

/** The user's own webmail, which the PhoeniX extension sends from in this browser. */
export interface Mailbox {
  id: string;
  /** The sender's name: an email going from this mailbox is signed with it. */
  name: string;
  provider: Provider;
  email: string;
  daily_limit: number;
  /** When a test email last went from it. */
  verified_at: string | null;
  /** Why it is held: the extension couldn't send from it. Its emails wait. */
  problem: string;
  last_sent_at: string | null;
  sent_today: number;
}

export interface MailboxForm {
  name: string;
  provider: Provider;
  email: string;
  daily_limit: number;
}

/** One email of a proposal: what became of it. */
export interface SentEmail {
  id: string;
  to_email: string;
  to_name: string;
  status: OutboxStatus;
  problem: string;
  mailbox_id: string | null;
  from_email: string;
  created_at: string;
  send_after: string | null;
  sent_at: string | null;
}

export type RecipientStatus = "verified" | "likely" | "seen" | "unconfirmed";

/** An address found for a posting's client, offered on the To line. */
export interface Recipient {
  address: string;
  name: string;
  role: string;
  status: RecipientStatus;
  source: string;
  last: { status: OutboxStatus; at: string } | null;
}

export interface SendForm {
  proposal_id: string;
  mailbox_id: string;
  recipients: { address: string; name: string }[];
}

export const MAIL_KEY = ["mail"];
export const recipientsKey = (jobId: string) => ["mail", "recipients", jobId];

const BASE = "/api/v1/shared/email";
const call = <T>(path: string, method: string, body?: unknown) =>
  request<T>(`${BASE}${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
// What goes into the outbox goes now: the extension is woken rather than left to its next look.
const thenSend = async <T>(work: Promise<T>): Promise<T> => {
  const out = await work;
  void sendOutboxNow();
  return out;
};

export const mail = {
  mailboxes: () => request<Mailbox[]>(BASE),
  addMailbox: (body: MailboxForm) => call<Mailbox>("/mailboxes", "POST", body),
  changeMailbox: (id: string, body: { name?: string; daily_limit?: number }) =>
    call<Mailbox>(`/mailboxes/${id}`, "PATCH", body),
  resumeMailbox: (id: string) =>
    thenSend(call<Mailbox>(`/mailboxes/${id}/resume`, "POST")),
  removeMailbox: (id: string) => call<void>(`/mailboxes/${id}`, "DELETE"),

  /** What the finders found for the posting's client, for the To line. */
  recipients: (jobId: string) =>
    call<Recipient[]>(`/recipients/${jobId}`, "GET"),
  /** An email proposal as it is stored, one email to each address. */
  send: (form: SendForm) =>
    thenSend(
      call<{ queued: SentEmail[]; skipped: string[] }>("/send", "POST", form),
    ),
  retry: (id: string, mailboxId?: string) =>
    thenSend(
      call<SentEmail>(`/outbox/${id}/retry`, "POST", {
        mailbox_id: mailboxId ?? null,
      }),
    ),
  cancel: (id: string) => call<void>(`/outbox/${id}`, "DELETE"),
};

/** The webmail the extension can send from; the address picks one as it is typed. */
export const WEBMAIL: { id: Provider; label: string; domains: string[] }[] = [
  {
    id: "gmail",
    label: "Gmail / Google Workspace",
    domains: ["gmail.com", "googlemail.com"],
  },
  {
    id: "outlook",
    label: "Outlook.com / Hotmail",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
  },
  { id: "office", label: "Outlook for work or school", domains: [] },
];

export const webmailLabel = (provider: Provider) =>
  WEBMAIL.find((w) => w.id === provider)?.label ?? provider;

/** The web app's own name, as the person opens it. */
export const webmailApp = (provider: Provider) =>
  provider === "gmail" ? "Gmail" : "Outlook";

export function providerFor(email: string): Provider | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return WEBMAIL.find((w) => w.domains.includes(domain))?.id ?? null;
}

/** Whether a webmail tab open in this browser can send from this mailbox. */
export function hasTab(mailbox: Mailbox, tabs: MailTab[]): boolean {
  return tabs.some(
    (tab) =>
      tab.provider === mailbox.provider &&
      (tab.email === null || tab.email === mailbox.email.toLowerCase()),
  );
}

/** The mailbox's own inbox, to open in this browser: Gmail opens the account asked for. */
export function webmailUrl(mailbox: Mailbox): string {
  if (mailbox.provider === "gmail")
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox.email)}`;
  return mailbox.provider === "outlook"
    ? "https://outlook.live.com/mail/"
    : "https://outlook.office.com/mail/";
}

/** What became of a proposal's emails, in a few words: who it reached, what waits, what failed. */
export function sendsSummary(
  emails: SentEmail[],
): { text: string; tone: "ok" | "warn" | "bad" } | null {
  if (!emails.length) return null;
  const sent = emails.filter((e) => e.status === "sent");
  const waiting = emails.filter(
    (e) => e.status === "queued" || e.status === "sending",
  ).length;
  const failed = emails.filter((e) => e.status === "failed").length;
  const parts = [
    sent.length === 1 ? `Sent to ${sent[0]!.to_email}` : "",
    sent.length > 1 ? `Sent to ${sent.length}` : "",
    waiting ? `${waiting} waiting` : "",
    failed ? `${failed} failed` : "",
  ].filter(Boolean);
  return {
    text: parts.join(" · "),
    tone: failed ? "bad" : waiting ? "warn" : "ok",
  };
}

/** The writer's sign-off when it knows no name. */
export const NO_NAME = "[Your name]";

/**
 * The body signed by `to`: where `from` (the sender it was signed by) last
 * appears, the sign-off, else the writer's [Your name]. Unchanged when neither
 * is there.
 */
export function resign(
  body: string,
  from: string | null | undefined,
  to: string,
): string {
  for (const old of [from, NO_NAME]) {
    if (!old || !to || old === to) continue;
    const at = body.lastIndexOf(old);
    if (at >= 0) return body.slice(0, at) + to + body.slice(at + old.length);
  }
  return body;
}
