/**
 * Email: the user's mailboxes, the one outbox every feature sends through, and
 * sending to the addresses found for Upwork postings' clients
 * (`/api/v1/shared/email`). The PhoeniX extension sends each email in the
 * user's own webmail tab, as they would by hand.
 */
import { request } from "@/lib/api";
import { type MailTab, sendOutboxNow } from "@/lib/extension-bridge";

export type Provider = "gmail" | "outlook" | "office";
export type OutboxStatus = "queued" | "sending" | "sent" | "failed";

/** The user's own webmail, which the PhoeniX extension sends from in this browser. */
export interface Mailbox {
  id: string;
  provider: Provider;
  email: string;
  daily_limit: number;
  verified_at: string | null;
  problem: string;
  sent_today: number;
}

export interface MailboxForm {
  provider: Provider;
  email: string;
  daily_limit: number;
}

export interface OutboxEmail {
  id: string;
  to_email: string;
  to_name: string;
  subject: string;
  body: string;
  status: OutboxStatus;
  problem: string;
  source: "upwork" | "outreach";
  about: string;
  job_id: string | null;
  outreach_list_id: string | null;
  outreach_contact_id: string | null;
  mailbox_id: string | null;
  from_email: string;
  created_at: string;
  send_after: string | null;
  sent_at: string | null;
}

export interface MailOverview {
  mailboxes: Mailbox[];
  outbox: OutboxEmail[];
}

export type RecipientStatus = "verified" | "likely" | "seen" | "unconfirmed";

export interface Recipient {
  address: string;
  name: string;
  role: string;
  status: RecipientStatus;
  source: string;
  last: { status: OutboxStatus; at: string } | null;
}

export interface UpworkClient {
  job_id: string;
  upwork_id: string;
  title: string;
  company: string;
  person: string;
  found_at: string | null;
  recipients: Recipient[];
  draft: { proposal_id: string; subject: string; body: string } | null;
}

export interface SendForm {
  mailbox_id: string;
  job_id: string;
  subject: string;
  body: string;
  recipients: { address: string; name: string }[];
}

export const MAIL_KEY = ["mail"];
export const UPWORK_MAIL_KEY = ["mail", "upwork"];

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
  overview: () => request<MailOverview>(BASE),
  upwork: () => request<UpworkClient[]>(`${BASE}/upwork`),
  /** One posting's client, addresses found or not. */
  upworkClient: (jobId: string) =>
    request<UpworkClient>(`${BASE}/upwork/${jobId}`),
  send: (form: SendForm) =>
    thenSend(
      call<{ queued: OutboxEmail[]; skipped: string[] }>("/send", "POST", form),
    ),
  retry: (id: string, mailboxId?: string) =>
    thenSend(
      call<OutboxEmail>(`/outbox/${id}/retry`, "POST", {
        mailbox_id: mailboxId ?? null,
      }),
    ),
  cancel: (id: string) => call<void>(`/outbox/${id}`, "DELETE"),

  addMailbox: (body: MailboxForm) => call<Mailbox>("/mailboxes", "POST", body),
  changeMailbox: (id: string, dailyLimit: number) =>
    call<Mailbox>(`/mailboxes/${id}`, "PATCH", { daily_limit: dailyLimit }),
  resumeMailbox: (id: string) =>
    thenSend(call<Mailbox>(`/mailboxes/${id}/resume`, "POST")),
  removeMailbox: (id: string) => call<void>(`/mailboxes/${id}`, "DELETE"),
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
