/**
 * Who a posting's client is, and their LinkedIn. The lookup runs on the
 * server's worker (the backend's `freelancing.client_finder`) and its answer
 * lives on the shared posting, coming back with the client watch. What the page
 * holds for the server to search with is read by `harvestPage`
 * (`@phoenix/upwork-page`).
 */
import type { Teammate } from "./portfolio";

export interface ClientLinkedIn {
  url: string;
  kind: "person" | "company";
  name: string;
  /** "Posted this job", their title at the company ("CTO"), or "Company page". */
  role: string;
  why: string;
  /** A search result or the page showed the address; false is the model's unconfirmed lead. */
  seen: boolean;
}

export interface ClientIdentity {
  person: string;
  company: string;
  summary: string;
  confidence: "high" | "medium" | "low" | "none";
  clues: string[];
  linkedin: ClientLinkedIn[];
  found_at: string;
  found_by: Teammate | null;
}
