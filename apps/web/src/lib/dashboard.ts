/** The Freelancing overview's numbers, as `GET /freelancing/dashboard` gives them. */

export type Range = 7 | 30 | 90;
export const RANGES: Range[] = [7, 30, 90];

export interface Series {
  key: string;
  label: string;
  /** One value per day of `Dashboard.days`. */
  values: number[];
}

export interface SkillCount {
  name: string;
  count: number;
}

export interface WaitingBid {
  track_id: string;
  job_id: string;
  title: string;
  kind: "proposal" | "email";
  submitted_at: string;
}

export interface AITask {
  key: string;
  label: string;
  calls: number;
  cost_usd: number;
  tokens: number;
}

export interface Dashboard {
  /** "2026-12-18", oldest first, on the user's own clock. */
  days: string[];
  timezone: string;
  postings: {
    total: number;
    series: Series[];
    skills: SkillCount[];
    skills_by_category: Record<string, SkillCount[]>;
  };
  bids: {
    email: number;
    proposal: number;
    /** Postings bid on in the range; an email and a proposal to one client count once. */
    postings: number;
    /** Of those postings, how many clients have replied. */
    replied: number;
    series: Series[];
    waiting: WaitingBid[];
    waiting_total: number;
  };
  ai: {
    calls: number;
    cost_usd: number;
    tokens: number;
    tasks: AITask[];
    cost: Series[];
    calls_daily: Series[];
  };
}

export const dashboardKey = (days: Range) => ["freelancing", "dashboard", days] as const;

/**
 * Each series keeps one colour wherever it appears, whatever its rank: the
 * validated categorical slots (`--series-1..8` in globals.css), in the order
 * the server lists them. "Other" and "not categorised" are two neutral greys, so
 * neither passes for a real category.
 */
const SLOTS: Record<string, number> = {
  // Upwork categories
  web: 1, data: 2, it: 3, design: 4, engineering: 5, marketing: 6, consulting: 7, admin: 8,
  // Bids, then replies
  email: 1, proposal: 2, email_replies: 3, messages: 4,
  // AI tasks
  proposals: 1, client_finder: 2, portfolio: 3, screening: 4, resumes: 5, auto_apply: 6, profile: 7, outreach: 8,
};

/** The server's key for postings it has not sorted into a category yet. */
export const NOT_CATEGORISED = "none";

export function seriesColor(key: string): string {
  if (key === NOT_CATEGORISED) return "var(--series-none)";
  const slot = SLOTS[key];
  return slot ? `var(--series-${slot})` : "var(--series-other)";
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

export function formatCount(n: number): string {
  return Math.abs(n) >= 10_000 ? compact.format(n) : whole.format(Math.round(n));
}

export function formatUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return "<$0.01";
  return n >= 100 ? `$${whole.format(Math.round(n))}` : `$${n.toFixed(2)}`;
}

/** A cost axis label with the decimals its step between ticks needs: $5, $2.50, $0.025. */
export function formatUsdTick(n: number, step: number): string {
  const places = step.toFixed(6).replace(/\.?0+$/, "").split(".")[1]?.length ?? 0;
  return `$${n.toFixed(places === 0 ? 0 : Math.max(2, places))}`;
}

/** "2026-12-18" read as that calendar day, never shifted by the browser's zone. */
export function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}
