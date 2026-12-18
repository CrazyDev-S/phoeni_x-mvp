/**
 * Asking the PhoeniX extension for something from the portal. In a browser the
 * extension runs a small relay on the portal's own origin, so the page needs no
 * extension id: the two exchange window messages, and a page without the
 * extension simply hears nothing back. The desktop app is not in a browser, so
 * there the extension connects to the app (`apps/desktop/src-tauri/src/bridge.rs`)
 * and the same messages go over that connection.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isDesktop } from "./desktop";

export interface UpworkCheckAll {
  /** Upwork tabs showing a search or feed, each refreshed. */
  lists: number;
  /** Postings those refreshes put in the shared list for the first time. */
  added: number;
  /** Refreshes that did not come back with postings, or whose postings were not saved. */
  failed: number;
  paused: boolean;
  signedOut: boolean;
}

/** One page of a freelancer's Upwork profile, as the extension read it. */
export interface ProfileView {
  url: string;
  title: string | null;
  text: string;
}

export type ProfileRead =
  | { ok: true; views: ProfileView[] }
  | {
      ok: false;
      reason: "not-a-profile" | "signed-out" | "blocked" | "unreadable";
    };

// The relay answers "started" at once; silence this long means no extension.
const ANSWER_MS = 800;
// Each tab's refresh reports within 30 s, and the tabs refresh side by side.
const CHECK_MS = 45_000;
// The extension gives up reading more profile pages after 75 s.
const PROFILE_MS = 100_000;
// Sending a test email, and the pause before its tab closes, fit inside this.
const TEST_MS = 150_000;

type Asked<T> =
  | { kind: "done"; result: T }
  /** The extension heard the request but could not finish it. */
  | { kind: "failed" }
  /** No extension in this browser, or not set up for this portal's address. */
  | { kind: "absent" };

interface Reply {
  source?: string;
  type?: string;
  id?: string;
  result?: unknown;
}

/** How requests reach the extension, and its replies come back. */
interface Line {
  listen(heard: (reply: Reply | null) => void): Promise<() => void>;
  send(message: Record<string, unknown>): Promise<unknown>;
}

const inBrowser: Line = {
  async listen(heard) {
    const onMessage = (event: MessageEvent) => {
      if (event.source === window) heard(event.data as Reply | null);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  },
  async send(message) {
    window.postMessage(message, window.location.origin);
  },
};

const inDesktop: Line = {
  listen: (heard) => listen<Reply>("extension-reply", (event) => heard(event.payload)),
  send: (message) => invoke("extension_send", { message }),
};

async function ask<T>(
  type: string,
  payload: Record<string, unknown>,
  waitMs: number,
): Promise<Asked<T>> {
  const line = isDesktop() ? inDesktop : inBrowser;
  const id = Math.random().toString(36).slice(2);
  let heard: (reply: Reply | null) => void = () => undefined;
  const stop = await line.listen((reply) => heard(reply));

  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;

    const done = (outcome: Asked<T>) => {
      clearTimeout(timer);
      stop();
      resolve(outcome);
    };
    heard = (data) => {
      if (data?.source !== "phoenix-extension" || data.id !== id) return;
      if (data.type === `${type}:started`) {
        clearTimeout(timer);
        timer = setTimeout(() => done({ kind: "failed" }), waitMs);
      } else if (data.type === `${type}:done`) {
        done(
          data.result
            ? { kind: "done", result: data.result as T }
            : { kind: "failed" },
        );
      }
    };

    timer = setTimeout(() => done({ kind: "absent" }), ANSWER_MS);
    void line.send({ source: "phoenix-portal", type, id, ...payload });
  });
}

export type UpworkCheckOutcome =
  | { kind: "checked"; result: UpworkCheckAll }
  | { kind: "failed" }
  | { kind: "absent" };

/** Refresh every Upwork search or feed open in this browser now, and tally what came in. */
export async function checkUpwork(): Promise<UpworkCheckOutcome> {
  const outcome = await ask<UpworkCheckAll>("upwork:check", {}, CHECK_MS);
  return outcome.kind === "done"
    ? { kind: "checked", result: outcome.result }
    : outcome;
}

/** Have the extension open a freelancer's Upwork profile in this browser and read its pages. */
export function readUpworkProfile(url: string): Promise<Asked<ProfileRead>> {
  return ask<ProfileRead>("upwork:profile", { url }, PROFILE_MS);
}

/**
 * Tell the extension that the posting at `url`, just opened in this browser,
 * should find its client: its card does once it has read the page.
 */
export function askToFindClient(url: string): Promise<Asked<{ ok: true }>> {
  return ask<{ ok: true }>("upwork:client", { url }, 5_000);
}

export type ExtensionState = "absent" | "signed-out" | "ready";

/** A webmail tab open in this browser; Gmail's says which account it is signed in to. */
export interface MailTab {
  provider: string;
  email: string | null;
}

/** Whether the PhoeniX extension runs in this browser, and the webmail tabs it can send emails in. */
export async function mailState(): Promise<{ extension: ExtensionState; tabs: MailTab[] }> {
  const outcome = await ask<{ signedIn: boolean; tabs?: MailTab[] }>("mail:hello", {}, 5_000);
  if (outcome.kind !== "done") return { extension: "absent", tabs: [] };
  return {
    extension: outcome.result.signedIn ? "ready" : "signed-out",
    tabs: outcome.result.tabs ?? [],
  };
}

/** Wake the extension to send the outbox now. Without one, the outbox waits for it. */
export async function sendOutboxNow(): Promise<void> {
  await ask("mail:send", {}, 5_000);
}

export interface MailboxTest {
  sent: boolean;
  problem: string;
}

/** Have the extension send a mailbox a test email in its webmail tab in this browser. */
export function testMailbox(mailbox: {
  id: string;
  provider: string;
  email: string;
}): Promise<Asked<MailboxTest>> {
  return ask<MailboxTest>("mail:test", { mailbox }, TEST_MS);
}

/** How a mailbox stands in this browser, as the extension reads its webmail tab. */
export interface MailboxCheck {
  id: string;
  state: "ready" | "other-account" | "signed-out" | "changed" | "no-tab" | "asleep";
  detail: string;
}

/** Have the extension read each mailbox's webmail tab: open, signed in as it, able to write. It clicks nothing. */
export function checkMailboxes(
  mailboxes: { id: string; provider: string; email: string }[],
): Promise<Asked<MailboxCheck[]>> {
  return ask<MailboxCheck[]>("mail:check", { mailboxes }, 20_000);
}
