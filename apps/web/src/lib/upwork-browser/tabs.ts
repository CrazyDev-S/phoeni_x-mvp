/**
 * The Upwork browser's tabs as the person left them, and what each one is.
 * Kept in this computer's storage, so the app opens on the same tabs; a tab's
 * page only loads again when it is first shown.
 */
import { isApplyPage, openPosting, postingIn, readsJobs } from "@phoenix/upwork-page";

export interface SavedTab {
  id: string;
  url: string;
  title: string;
}

export interface SavedTabs {
  tabs: SavedTab[];
  active: string | null;
}

/** What a tab shows, for its mark and for what the side bar offers. */
export type TabKind = "posting" | "apply" | "list" | "signin" | "page";

export const UPWORK_HOME = "https://www.upwork.com/nx/find-work/";

const KEY = "phoenix.upwork.tabs";
const SIGN_IN = /^\/(ab\/account-security|nx\/login|ab\/login)/;

let made = 0;
export const newTabId = () => `t${Date.now().toString(36)}${(made++).toString(36)}`;

export function loadTabs(): SavedTabs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as SavedTabs | null;
    if (saved && Array.isArray(saved.tabs)) return saved;
  } catch {
    // Unreadable: start with no tabs.
  }
  return { tabs: [], active: null };
}

export function saveTabs(saved: SavedTabs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Storage blocked: the tabs last for this visit.
  }
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function isUpwork(url: string): boolean {
  const parsed = parse(url);
  return parsed?.protocol === "https:" && (parsed.hostname === "upwork.com" || parsed.hostname.endsWith(".upwork.com"));
}

export function kindOf(url: string): TabKind {
  const parsed = parse(url);
  if (!parsed) return "page";
  if (isApplyPage(url)) return "apply";
  if (openPosting(url)) return "posting";
  if (SIGN_IN.test(parsed.pathname)) return "signin";
  return readsJobs(parsed) ? "list" : "page";
}

/** The posting a tab is about, its own page or its proposal form, or null. */
export const postingOf = (url: string) => postingIn(url);

/** A page's own title, without Upwork's trailing name; or what its address says it is. */
export function titleOf(url: string, pageTitle = ""): string {
  const own = pageTitle
    .replace(/\s+[-|–]\s+Upwork\s*$/i, "")
    .replace(/\s+[-|–]\s+Freelance Job.*$/i, "")
    .trim();
  if (own) return own;
  const parsed = parse(url);
  const query = parsed?.searchParams.get("q");
  switch (kindOf(url)) {
    case "posting":
      return "Job";
    case "apply":
      return "Proposal";
    case "signin":
      return "Sign in";
    case "list":
      return query ? `Search: ${query}` : parsed?.pathname.startsWith("/nx/find-work") ? "Find work" : "Jobs";
    default:
      return parsed?.hostname.replace(/^www\./, "") ?? url;
  }
}
