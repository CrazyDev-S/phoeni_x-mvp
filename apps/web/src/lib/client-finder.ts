/**
 * Who a posting's client is, and every way to reach them. The lookup runs on the
 * server's worker (the backend's `freelancing.client_finder`), from everything
 * the posting's page holds; its answer lives on the shared posting
 * (`JobDetail.client_identity`), so a teammate's lookup shows for everyone.
 */
import type { PortfolioSearch } from "@/lib/freelancing";

/** A person's email from the email finder (backend `shared.email_finder`); never a raw guess. */
export interface FoundEmail {
  address: string;
  kind: "work" | "personal";
  /** "verified": published as theirs, or a contact service verified it. "likely": the company's known pattern makes it. */
  status: "verified" | "likely";
  /** Who found it: "Published on acme.com", "Pattern of 3", "Apollo". */
  service: string;
  found_at: string;
}

export type ChannelType =
  | "linkedin"
  | "email"
  | "whatsapp"
  | "telegram"
  | "phone"
  | "discord"
  | "booking"
  | "x"
  | "instagram"
  | "facebook"
  | "github"
  | "youtube"
  | "tiktok"
  | "skype"
  | "website"
  | "other";

/** One way to reach a contact (the backend's `shared.channels`). */
export interface ClientChannel {
  type: ChannelType;
  /** What to show: "@acme", "+1 555 010 2030", "calendly.com/jane". */
  value: string;
  /** What a click opens (https://, mailto:, tel:); empty for a bare handle. */
  url: string;
  /** The page or search result that showed it. */
  source: string;
  /** A search result or a page read showed it; false is the model's unconfirmed lead. */
  seen: boolean;
}

/** The person who posted, one of the company's top people, or the company itself. */
export interface ClientContact {
  kind: "person" | "company";
  name: string;
  /** "Posted this job", their title at the company ("CTO"), or "Company". */
  role: string;
  why: string;
  /** Most direct first. */
  channels: ClientChannel[];
  /** Emails anyone on the team found for this person. */
  emails: FoundEmail[];
}

export interface ClientIdentity {
  person: string;
  company: string;
  summary: string;
  confidence: "high" | "medium" | "low" | "none";
  clues: string[];
  contacts: ClientContact[];
  /** The domain the company's addresses are at, for the email finder; empty when unknown. */
  domain: string;
  found_at: string;
  found_by: { name: string; you: boolean } | null;
}

/** The lookup on the server's worker: running now (anyone's), or this user's that failed. */
export type ClientSearch = PortfolioSearch;

export const SURE: Record<ClientIdentity["confidence"], string> = {
  high: "Sure",
  medium: "Likely",
  low: "A lead",
  none: "Unknown",
};

/** A person's LinkedIn profile: what the email finder looks them up by. */
export function linkedinOf(contact: ClientContact): string | null {
  if (contact.kind !== "person") return null;
  return contact.channels.find((c) => c.type === "linkedin" && c.url.includes("/in/"))?.url ?? null;
}

export function channelCount(contacts: ClientContact[]): number {
  return contacts.reduce((sum, contact) => sum + contact.channels.length, 0);
}
