/**
 * A posting's related portfolio in the extension. The list lives on the shared
 * posting (the backend's `freelancing.portfolio`, found on its worker) and
 * comes with the client watch; it is shown and picked on the watch card on
 * Upwork. The picks are this browser's, per posting, for the side panel's
 * proposal writer to cite.
 */
import { useEffect, useState } from "react";

export interface Teammate {
  name: string;
  you: boolean;
}

/** A live product like the posting's: another company's, cited as an example, never as the freelancer's work. */
export interface PortfolioLink {
  url: string;
  name: string;
}

export interface Portfolio {
  /** What every link shows: the work the posting asks for. Empty on lists found before it was asked. */
  match: string;
  kind: "mobile" | "web";
  links: PortfolioLink[];
  found_at: string;
  found_by: Teammate | null;
}

/** A web search on the server's worker: running now (anyone's), or this user's that failed. */
export interface SearchRun {
  started_at: string;
  by: Teammate | null;
  running: boolean;
  error: string | null;
}

const PICKS = "portfolioPicks:";

/**
 * The links picked on posting `jobId` for the next draft to cite. In the
 * extension's storage, so the card on Upwork and the side panel share them as
 * they change; an empty pick removes the posting's entry.
 */
export function usePicks(jobId: string): [PortfolioLink[], (next: PortfolioLink[]) => void] {
  const key = PICKS + jobId;
  const [picked, setPicked] = useState<PortfolioLink[]>([]);

  useEffect(() => {
    let live = true;
    setPicked([]);
    void chrome.storage.local.get(key).then((stored) => {
      if (live) setPicked((stored[key] as PortfolioLink[] | undefined) ?? []);
    });
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && key in changes) setPicked((changes[key].newValue as PortfolioLink[] | undefined) ?? []);
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      live = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, [key]);

  const save = (next: PortfolioLink[]) => {
    setPicked(next);
    void (next.length ? chrome.storage.local.set({ [key]: next }) : chrome.storage.local.remove(key));
  };
  return [picked, save];
}

/** Where a link goes, short: the store for an app listing, else host and path. */
export function where(url: string): { label: string; store: boolean } {
  try {
    const { hostname, pathname } = new URL(url);
    if (hostname === "apps.apple.com") return { label: "App Store", store: true };
    if (hostname === "play.google.com") return { label: "Google Play", store: true };
    return { label: hostname.replace(/^www\./, "") + pathname.replace(/\/$/, ""), store: false };
  } catch {
    return { label: url, store: false };
  }
}
