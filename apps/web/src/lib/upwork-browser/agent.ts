/**
 * What runs inside the Upwork browser's pages. The desktop app gives each of its
 * Upwork tabs this script (`page_open`'s `script`), and that tab's page tells the
 * portal what it lists or shows, and answers what the portal asks, through the
 * one command Upwork's pages may call (`page_report`).
 *
 * The readers are the extension's own (`@phoenix/upwork-page`), so the shared
 * list and the client watch get exactly what Chrome would have sent. Like them,
 * everything here is self-contained: a page runs it from its source text.
 * Nothing is left on the page for Upwork to see, no global, no storage, except
 * the one-shot note a refresh leaves itself across the reload.
 */
import { readersSource, type CapturedJob, type Readers } from "@phoenix/upwork-page";

/** IDE keys pressed while the page has the keyboard: the portal never hears them otherwise. */
export type Shortcut = "close" | "new" | "next" | "previous";

/** A page's news, as `onPageReport` brings it. */
export type AgentReport =
  | {
      kind: "page";
      url: string;
      title: string;
      /** The postings the page lists, or the one it shows (`harvest`). */
      jobs: CapturedJob[];
      /** The first read with postings after the portal refreshed this list. */
      refreshed: boolean;
    }
  /** Someone clicked, typed or scrolled in the page (said at most every 10 seconds). */
  | { kind: "use" }
  | { kind: "key"; key: Shortcut }
  | { kind: "answer"; id: number; value: unknown };

/** What the portal can ask a page. */
export type Question =
  /** Upwork's store for the posting: the open page, or `fresh` from a hidden reload of it. */
  | { what: "store"; key: string; fresh: boolean; everything?: boolean }
  /** Everything the page holds about the posting, hidden parts included, for the client finder. */
  | { what: "page"; key: string };

/** Lasts across a reload, so the page that comes back knows the portal refreshed it. */
const REFRESHED = "phoenix.upwork.refreshed";

type Bridge = { __TAURI_INTERNALS__?: { invoke(cmd: string, args: unknown): Promise<unknown> } };

function agent(readers: Readers, refreshedKey: string): void {
  if (window.top !== window || location.hostname !== "www.upwork.com") return;
  const say = (report: unknown) => {
    try {
      void (window as unknown as Bridge).__TAURI_INTERNALS__?.invoke("page_report", { report });
    } catch {
      // Not the desktop app's Upwork browser after all: nobody to tell.
    }
  };

  let refreshed = false;
  try {
    refreshed = sessionStorage.getItem(refreshedKey) !== null;
    sessionStorage.removeItem(refreshedKey);
  } catch {
    // Storage blocked: a refresh just is not reported as one.
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let waitingSince = 0;
  let lastHref = "";
  let lastPrint = "";
  let lastUse = 0;

  const read = () => {
    waitingSince = 0;
    const jobs = readers.harvest(document, location);
    const print = `${location.href}|${document.title}|${jobs.map(readers.fingerprint).join(",")}`;
    if (print === lastPrint) return;
    lastPrint = print;
    say({ kind: "page", url: location.href, title: document.title, jobs, refreshed: refreshed && jobs.length > 0 });
    if (jobs.length) refreshed = false;
  };
  // Settle for a moment after the page changes, but never wait more than 4s.
  const schedule = () => {
    const now = Date.now();
    waitingSince ||= now;
    clearTimeout(timer);
    timer = setTimeout(read, Math.min(1200, Math.max(0, 4000 - (now - waitingSince))));
  };
  const start = () => {
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    // Upwork moves in-app (a slide-over opening is an address change), sometimes without redrawing.
    lastHref = location.href;
    setInterval(() => {
      if (location.href === lastHref) return;
      lastHref = location.href;
      schedule();
    }, 1000);
    schedule();
  };

  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    addEventListener(
      type,
      () => {
        const now = Date.now();
        if (now - lastUse > 10_000) say({ kind: "use" });
        lastUse = now;
      },
      { capture: true, passive: true },
    );
  }
  addEventListener(
    "keydown",
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const shortcut =
        key === "w" ? "close" : key === "t" ? "new" : key === "tab" ? (event.shiftKey ? "previous" : "next") : null;
      if (!shortcut) return;
      event.preventDefault();
      event.stopPropagation();
      say({ kind: "key", key: shortcut });
    },
    { capture: true },
  );

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}

function answer(readers: Readers, id: number, question: Question): void {
  const reply = (value: unknown) => {
    try {
      void (window as unknown as Bridge).__TAURI_INTERNALS__?.invoke("page_report", {
        report: { kind: "answer", id, value },
      });
    } catch {
      // Nobody to tell.
    }
  };
  Promise.resolve()
    .then((): unknown =>
      question.what === "store"
        ? readers.readUpworkJob(question.key, question.fresh, question.fresh ? 20_000 : 8_000, question.everything)
        : readers.harvestPage(document, question.key),
    )
    .then(reply, () => reply(null));
}

function reload(refreshedKey: string): void {
  try {
    sessionStorage.setItem(refreshedKey, String(Date.now()));
  } catch {
    // The page still refreshes; it just is not reported as one.
  }
  location.reload();
}

/** The script every page of the Upwork browser runs. */
export const agentScript = () => `(${agent})(${readersSource()}, ${JSON.stringify(REFRESHED)});`;

/** Ask a page; it answers with `{ kind: "answer", id }`. */
export const questionScript = (id: number, question: Question) =>
  `(${answer})(${readersSource()}, ${id}, ${JSON.stringify(question)});`;

/** Refresh a list, as F5 would, telling the page that comes back it was a refresh. */
export const refreshScript = () => `(${reload})(${JSON.stringify(REFRESHED)});`;
