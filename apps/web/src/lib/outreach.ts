import { request } from "@/lib/api";
import { sendOutboxNow } from "@/lib/extension-bridge";
import { styleFields } from "@/lib/resume-style";

export type ContactStatus =
  | "new"
  | "preparing"
  | "ready"
  | "failed"
  | "queued"
  | "sending"
  | "sent"
  | "skipped";
export type Provider = "gmail" | "outlook" | "office";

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

export interface OutreachList {
  id: string;
  name: string;
  created_at: string;
  base_resume_id: string | null;
  mailbox_id: string | null;
  angle: string;
  is_preparing: boolean;
  total: number;
  counts: Partial<Record<ContactStatus, number>>;
}

export interface ContactRow {
  id: string;
  email: string;
  full_name: string;
  first_name: string;
  company: string;
  website: string;
  is_role_address: boolean;
  status: ContactStatus;
  problem: string;
  phase: string | null;
  percent: number;
  sent_at: string | null;
  tailored_resume_id: string | null;
}

export interface Named {
  name: string;
  what: string;
}

export interface Research {
  name: string;
  website: string;
  industry: string;
  core_focus: string;
  flagship: Named[];
  products: Named[];
  technologies: string[];
  openings: { title: string; url: string }[];
  projects: string[];
  careers_url: string;
  sources: string[];
}

export interface Contact extends ContactRow {
  job_title: string;
  company_name: string;
  domain: string;
  cells: Record<string, string>;
  subject: string;
  body: string;
  research: Research | null;
  researched_at: string | null;
  sent_from: string;
  send_after: string | null;
  cost_usd_micros: number;
}

export interface ListDetail extends OutreachList {
  contacts: ContactRow[];
}

export interface Overview {
  lists: OutreachList[];
  mailboxes: Mailbox[];
  resumes: { id: string; display_name: string }[];
}

export interface Found {
  rows: number;
  added: number;
  invalid: number;
  duplicates: number;
  over_limit: number;
  already_emailed: number;
}

export interface MailboxForm {
  provider: Provider;
  email: string;
  daily_limit: number;
}

export const OUTREACH_KEY = ["outreach"];
export const listKey = (id: string) => ["outreach", "list", id];
export const contactKey = (id: string) => ["outreach", "contact", id];

const BASE = "/api/v1/remote/outreach";
const call = <T>(path: string, method: string, body?: unknown) =>
  request<T>(`${BASE}${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const outreach = {
  overview: () => request<Overview>(BASE),

  upload: (
    file: File,
    fields: { base_resume_id?: string; mailbox_id?: string; angle?: string },
  ) => {
    const form = new FormData();
    form.append("file", file);
    for (const [key, value] of Object.entries(fields))
      if (value) form.append(key, value);
    return request<{ list: ListDetail; found: Found }>(`${BASE}/lists`, {
      method: "POST",
      body: form,
    });
  },
  list: (id: string) => request<ListDetail>(`${BASE}/lists/${id}`),
  changeList: (
    id: string,
    body: Partial<
      Pick<OutreachList, "name" | "base_resume_id" | "mailbox_id" | "angle">
    >,
  ) => call<ListDetail>(`/lists/${id}`, "PATCH", body),
  deleteList: (id: string) => call<void>(`/lists/${id}`, "DELETE"),
  prepare: (id: string, contactIds?: string[]) =>
    call<ListDetail>(`/lists/${id}/prepare`, "POST", {
      contact_ids: contactIds ?? null,
    }),
  pause: (id: string) => call<ListDetail>(`/lists/${id}/pause`, "POST"),
  // The attached resume is drawn in the look chosen for every download.
  // Into the outbox, then the extension is woken to send it now rather than at its next look.
  send: async (id: string, contactIds?: string[]) => {
    const detail = await call<ListDetail>(`/lists/${id}/send`, "POST", {
      contact_ids: contactIds ?? null,
      ...styleFields(),
    });
    void sendOutboxNow();
    return detail;
  },
  hold: (id: string, contactIds?: string[]) =>
    call<ListDetail>(`/lists/${id}/hold`, "POST", {
      contact_ids: contactIds ?? null,
    }),

  contact: (id: string) => request<Contact>(`${BASE}/contacts/${id}`),
  changeContact: (
    id: string,
    body: Partial<
      Pick<
        Contact,
        "first_name" | "company_name" | "website" | "subject" | "body"
      >
    > & { skipped?: boolean },
  ) => call<Contact>(`/contacts/${id}`, "PATCH", body),
  redo: (id: string, research = false) =>
    call<Contact>(`/contacts/${id}/redo`, "POST", { research }),

  addMailbox: (body: MailboxForm) => call<Mailbox>("/mailboxes", "POST", body),
  changeMailbox: (id: string, dailyLimit: number) =>
    call<Mailbox>(`/mailboxes/${id}`, "PATCH", { daily_limit: dailyLimit }),
  removeMailbox: (id: string) => call<void>(`/mailboxes/${id}`, "DELETE"),
};

/** Still moving: worth polling. */
export const LIVE: ContactStatus[] = ["preparing", "queued", "sending"];

export const PHASES: { key: string; label: string }[] = [
  { key: "site", label: "Website" },
  { key: "research", label: "Research" },
  { key: "resume", label: "Resume" },
  { key: "draft", label: "Email" },
];

export function phaseLabel(phase: string | null): string {
  return (
    {
      queued: "Waiting its turn",
      site: "Finding the website",
      research: "Researching the company",
      resume: "Fitting your resume",
      draft: "Writing the email",
    }[phase ?? "queued"] ?? "Preparing"
  );
}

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

export function providerFor(email: string): Provider | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return WEBMAIL.find((w) => w.domains.includes(domain))?.id ?? null;
}
