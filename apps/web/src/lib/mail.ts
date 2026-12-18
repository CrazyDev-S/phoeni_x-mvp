/**
 * Email: the user's mailboxes (registered, connected, tested and checked) and
 * sending an email from them (`/api/v1/shared/email`). Every browser with the
 * PhoeniX extension tells the server which webmail accounts are open in it; a
 * registered mailbox stands as its best tab anywhere, and the others are
 * offered to register. The extension writes and sends each email in the
 * user's own webmail tab, as they would by hand. What became of an email shows
 * where it was written: on its proposal, or on its Outreach list.
 */
import { request } from "@/lib/api";

export type Provider = "gmail" | "outlook" | "office";
export type OutboxStatus = "queued" | "sending" | "sent" | "failed";

/** How a webmail tab stands, as the extension reads it: able to write, rested, signed out, or unreadable. */
export type AccountState = "ready" | "asleep" | "signed-out" | "changed";

/** How a mailbox stands: its best tab in any browser with the extension. */
export interface MailboxSeen {
  state:
    | AccountState
    /** Open in no browser with the extension. */
    | "no-tab"
    /** No browser with the extension has said anything lately. */
    | "offline";
  detail: string;
  /** The browser it was read in: "Chrome on Windows"; empty when no browser has it open. */
  where: string;
  at: string;
}

/** A webmail account open in one of the user's browsers and not registered yet. */
export interface OpenAccount {
  provider: Provider;
  /** Null when its page doesn't say which account it is (Outlook may not). */
  email: string | null;
  /** The person's name on the account. */
  name: string;
  state: AccountState;
  detail: string;
  /** The browser it is open in: "Chrome on Windows". */
  where: string;
  at: string;
}

/** The test email last asked for: waiting for that browser, being sent there, or how it went. */
export interface MailboxTest {
  state: "asked" | "sending" | "done";
  at: string;
  where: string;
  sent: boolean;
  problem: string;
}

/** The user's own webmail, which the PhoeniX extension sends from in the browser that has it open. */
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
  /** Null until a browser with the extension has looked. */
  seen: MailboxSeen | null;
  test: MailboxTest | null;
}

/** A test asked for and not back yet: the page keeps up with it. */
export const testing = (mailbox: Mailbox) =>
  mailbox.test?.state === "asked" || mailbox.test?.state === "sending";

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
export const OPEN_KEY = ["mail", "open"];
export const SCHEDULE_KEY = ["mail", "schedule"];

/** How often each browser with the extension checks which accounts are open, in minutes; 0: never on its own. */
export type CheckEvery = 0 | 1 | 10 | 30;
export const recipientsKey = (jobId: string) => ["mail", "recipients", jobId];

const BASE = "/api/v1/shared/email";
const call = <T>(path: string, method: string, body?: unknown) =>
  request<T>(`${BASE}${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const mail = {
  mailboxes: () => request<Mailbox[]>(BASE),
  /** The accounts open in the user's browsers right now that aren't registered. */
  available: () => call<OpenAccount[]>("/available", "GET"),
  schedule: () =>
    call<{ every_minutes: CheckEvery }>("/schedule", "GET").then(
      (r) => r.every_minutes,
    ),
  /** A new schedule: every browser with the extension online takes it at once. */
  setSchedule: (every: CheckEvery) =>
    call<{ every_minutes: CheckEvery }>("/schedule", "PUT", {
      every_minutes: every,
    }),
  /** Every browser with the extension online says now which accounts are open: back once they have. */
  check: () => call<void>("/check", "POST"),
  addMailbox: (body: MailboxForm) => call<Mailbox>("/mailboxes", "POST", body),
  changeMailbox: (id: string, body: { name?: string; daily_limit?: number }) =>
    call<Mailbox>(`/mailboxes/${id}`, "PATCH", body),
  resumeMailbox: (id: string) =>
    call<Mailbox>(`/mailboxes/${id}/resume`, "POST"),
  /**
   * A test email, sent to itself within seconds by the browser that has the
   * mailbox open. Refused, saying why, when no browser online has it.
   */
  testMailbox: (id: string) => call<Mailbox>(`/mailboxes/${id}/test`, "POST"),
  removeMailbox: (id: string) => call<void>(`/mailboxes/${id}`, "DELETE"),

  /** What the finders found for the posting's client, for the To line. */
  recipients: (jobId: string) =>
    call<Recipient[]>(`/recipients/${jobId}`, "GET"),
  /** An email proposal as it is stored, one email to each address: the browser that has the sender goes at once. */
  send: (form: SendForm) =>
    call<{ queued: SentEmail[]; skipped: string[] }>("/send", "POST", form),
  retry: (id: string, mailboxId?: string) =>
    call<SentEmail>(`/outbox/${id}/retry`, "POST", {
      mailbox_id: mailboxId ?? null,
    }),
  cancel: (id: string) => call<void>(`/outbox/${id}`, "DELETE"),
};

const WEBMAIL_LABEL: Record<Provider, string> = {
  gmail: "Gmail / Google Workspace",
  outlook: "Outlook.com / Hotmail",
  office: "Outlook for work or school",
};

export const webmailLabel = (provider: Provider) => WEBMAIL_LABEL[provider];

/** The web app's own name, as the person opens it. */
export const webmailApp = (provider: Provider) =>
  provider === "gmail" ? "Gmail" : "Outlook";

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
