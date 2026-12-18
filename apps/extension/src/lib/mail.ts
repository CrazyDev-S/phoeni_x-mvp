/**
 * The background half of Email: sending the outbox from the person's own webmail tab.
 *
 * The server keeps the outbox and its pace: `POST /email/outbox/next` hands out
 * one email, already marked sending, so it can never go twice. This half finds
 * the mailbox's tab, already open in this browser, and has `sendInPage` write
 * and send the email there the way the person would; then it reports how it
 * went. It never opens a tab: a mailbox with no tab open waits for one. No
 * password or sign-in ever leaves the browser.
 *
 * It wakes on an alarm, at the moment the server says the next email is due,
 * when a webmail tab finishes loading, and when the portal or the card on an
 * Upwork posting asks (`mail:send`). One email at a time.
 *
 * `check` reads how each mailbox stands in this browser without sending.
 */
import { api, getSettings, toBase64 } from "./api";
import { loaded } from "./page";
import {
  accountOf,
  MAIL_TAB_URLS,
  PROVIDER_NAME,
  probeInPage,
  providerOf,
  sendInPage,
  type PageFile,
  type Probe,
  type Provider,
  type Sent,
} from "./webmail";

const BASE = "/api/v1/shared/email";
const POLL = "mail";
const DUE = "mail:due";
// More than one per wake only when several mailboxes are due at once.
const PER_WAKE = 5;
// A webmail tab just loaded: its app sets itself up (Gmail's title names the account) before it's used.
const SETTLE_MS = 5_000;

interface OutboxItem {
  id: string;
  mailbox_id: string;
  provider: Provider;
  from_email: string;
  to: string;
  subject: string;
  body: string;
  attachment: boolean;
}

interface OutboxNext {
  item: OutboxItem | null;
  wait_seconds: number | null;
}

export interface TestMailbox {
  id: string;
  provider: Provider;
  email: string;
}

/** A webmail tab open in this browser, and the account it is signed in to when its page says. */
export interface MailTab {
  tabId: number;
  provider: Provider;
  email: string | null;
  discarded: boolean;
  active: boolean;
}

// The page says so just before it presses Send: a page that then goes elsewhere has sent.
let pressed = false;
// One send at a time.
let queue: Promise<unknown> = Promise.resolve();
const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
};

export function installMail(): void {
  const poll = () => chrome.alarms.create(POLL, { periodInMinutes: 5 });
  chrome.runtime.onInstalled.addListener(poll);
  chrome.runtime.onStartup.addListener(poll);
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === POLL || alarm.name === DUE) void sendDue();
  });
  // A webmail tab opened or loaded: what waited for it can go.
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.status === "complete" && providerOf(tab.url))
      setTimeout(() => void sendDue(), SETTLE_MS);
  });
  chrome.runtime.onMessage.addListener(
    (message: { type?: string; ms?: number }, _sender, reply) => {
      if (message?.type === "mail:pressed") pressed = true;
      // The card on an Upwork posting just put an email in the outbox.
      if (message?.type === "mail:send") void sendDue();
      // The page's waits: a timer here runs on time, one in a tab out of sight doesn't.
      if (message?.type === "mail:sleep") {
        setTimeout(() => reply(true), Math.min(Number(message.ms) || 0, 5_000));
        return true;
      }
      return false;
    },
  );
}

/** Every webmail tab open in this browser. */
export async function mailTabs(): Promise<MailTab[]> {
  const tabs = await chrome.tabs.query({ url: MAIL_TAB_URLS });
  return tabs.flatMap((tab) => {
    const provider = providerOf(tab.url);
    if (tab.id === undefined || !provider) return [];
    return [
      {
        tabId: tab.id,
        provider,
        email: provider === "gmail" ? accountOf(tab.title) : null,
        discarded: Boolean(tab.discarded),
        active: Boolean(tab.active),
      },
    ];
  });
}

/** Every email due now, one after another, then an alarm for when the next one is. */
export function sendDue(): Promise<void> {
  return exclusive(async () => {
    if (!(await getSettings()).token) return;
    for (let i = 0; i < PER_WAKE; i++) {
      const tabs = (await mailTabs()).filter(usable);
      // Nothing can go without a webmail tab; opening one wakes this again.
      if (!tabs.length) return;
      const next = await api<OutboxNext>(`${BASE}/outbox/next`, {
        method: "POST",
        body: JSON.stringify({
          tabs: tabs.map(({ provider, email }) => ({ provider, email })),
        }),
      }).catch(() => null);
      if (!next) return;
      if (!next.item) {
        if (next.wait_seconds)
          chrome.alarms.create(DUE, {
            when: Date.now() + next.wait_seconds * 1000,
          });
        return;
      }
      const { item } = next;
      const sent = await send(
        item.provider,
        item.from_email,
        item.to,
        item.subject,
        item.body,
        item.attachment ? () => attachment(item.id) : null,
      );
      await report(`${BASE}/outbox/${item.id}/delivery`, sent);
    }
  });
}

/** The mailbox sends itself a short email, a file attached, the same way the outbox goes. */
export function test(
  mailbox: TestMailbox,
): Promise<{ sent: boolean; problem: string }> {
  return exclusive(async () => {
    const file = async (): Promise<PageFile> => ({
      name: "PhoeniX test.txt",
      mime: "text/plain",
      base64: btoa(
        "PhoeniX sends emails from this mailbox, with a file attached like this one.",
      ),
    });
    const result = await send(
      mailbox.provider,
      mailbox.email,
      mailbox.email,
      "PhoeniX: test email",
      "This is a test from PhoeniX.\n\nYour emails will go out from this mailbox like this one: written and sent in your own Gmail or Outlook tab, as you would by hand.",
      file,
    );
    const sent = result.outcome === "sent";
    // No tab open isn't the mailbox's fault: it isn't held for it.
    if (result.outcome !== "waiting")
      await report(`${BASE}/mailboxes/${mailbox.id}/tested`, {
        sent,
        problem: result.problem,
      });
    return { sent, problem: result.problem };
  });
}

async function send(
  provider: Provider,
  from: string,
  to: string,
  subject: string,
  body: string,
  attachment: (() => Promise<PageFile>) | null,
): Promise<Sent> {
  const name = PROVIDER_NAME[provider];
  const tab = await tabFor(provider, from);
  if (!tab)
    return {
      outcome: "waiting",
      problem: `Open ${name}${provider === "gmail" ? ` as ${from}` : ""} in a tab of this browser: emails are written and sent there.`,
    };
  let file: PageFile | null = null;
  if (attachment) {
    try {
      file = await attachment();
    } catch {
      return {
        outcome: "temporary",
        problem: "Couldn't fetch the file to attach.",
      };
    }
  }
  // A tab the browser put to sleep to save memory has no page to work in until it loads again.
  if (tab.discarded)
    await loaded(tab.tabId, () => chrome.tabs.reload(tab.tabId));
  pressed = false;
  let result: Sent | undefined;
  let failure = "";
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.tabId },
      func: sendInPage,
      args: [{ provider, name, from, to, subject, body, file }],
    });
    result = frame?.result as Sent | undefined;
  } catch (error) {
    failure = ` (${(error as Error).message})`;
  }
  if (result?.outcome === "sent" || (!result && pressed))
    return { outcome: "sent", problem: "" };
  if (!providerOf((await chrome.tabs.get(tab.tabId).catch(() => null))?.url))
    return { outcome: "waiting", problem: `The ${name} tab closed.` };
  return (
    result ?? {
      outcome: "mailbox",
      problem: `Couldn't work in ${name}'s page${failure}.`,
    }
  );
}

/** How a mailbox stands in this browser: `no-tab`, `asleep` (the browser unloaded it), or what its page shows. */
export interface MailboxCheck {
  id: string;
  state: Probe["state"] | "no-tab" | "asleep";
  detail: string;
}

/** Each mailbox's tab read, never clicked: open, signed in as the mailbox, able to write a new message. */
export function checkMailboxes(
  mailboxes: TestMailbox[],
): Promise<MailboxCheck[]> {
  return Promise.all(mailboxes.map((m) => check(m)));
}

async function check(mailbox: TestMailbox): Promise<MailboxCheck> {
  const { id, provider } = mailbox;
  const name = PROVIDER_NAME[provider];
  const account = mailbox.email.toLowerCase();
  const open = (await mailTabs()).filter((tab) => tab.provider === provider);
  // Gmail's title names its account: the mailbox's own tab, else one that doesn't say yet.
  const tab =
    open.find((t) => t.email === account) ?? open.find((t) => t.email === null);
  if (!tab)
    return open.length
      ? {
          id,
          state: "other-account",
          detail: `Gmail is open as ${open.map((t) => t.email).join(", ")}, not ${mailbox.email}.`,
        }
      : {
          id,
          state: "no-tab",
          detail: `No ${name} tab is open in this browser.`,
        };
  if (tab.discarded)
    return tab.email === account
      ? {
          id,
          state: "ready",
          detail: `Open as ${mailbox.email}. The browser rested the tab; it wakes to send.`,
        }
      : {
          id,
          state: "asleep",
          detail: `${name} is open, but the browser rested its tab. Show it once to check.`,
        };
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.tabId },
      func: probeInPage,
      args: [{ provider, name, from: mailbox.email }],
    });
    const probe = frame?.result as Probe | undefined;
    if (probe) return { id, ...probe };
  } catch {
    // The tab is navigating, or closed meanwhile.
  }
  return {
    id,
    state: "changed",
    detail: `Couldn't read ${name}'s page. Try again in a moment.`,
  };
}

/** A tab that can send: Gmail's only once its title names the account, so it is never the wrong one. */
const usable = (tab: MailTab) => tab.provider !== "gmail" || tab.email !== null;

/**
 * The tab to send from: Gmail's signed in to this mailbox, or any of Outlook's
 * (its page doesn't say). Out of sight first, so the person's own tab is left be.
 */
async function tabFor(
  provider: Provider,
  from: string,
): Promise<MailTab | null> {
  const account = from.toLowerCase();
  const tabs = (await mailTabs()).filter(
    (tab) =>
      usable(tab) &&
      tab.provider === provider &&
      (tab.email === null || tab.email === account),
  );
  const rank = (tab: MailTab) => (tab.active ? 1 : 0);
  return tabs.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** The file that goes with the email, as the server renders it (Outreach's fitted resume). */
async function attachment(emailId: string): Promise<PageFile> {
  const { apiBase, token } = await getSettings();
  const res = await fetch(`${apiBase}${BASE}/outbox/${emailId}/attachment`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`attachment ${res.status}`);
  const named = /filename\*=UTF-8''([^;]+)/i.exec(
    res.headers.get("Content-Disposition") ?? "",
  )?.[1];
  const blob = await res.blob();
  return {
    name: named ? decodeURIComponent(named) : "Resume.pdf",
    mime: blob.type || "application/pdf",
    base64: await toBase64(blob),
  };
}

/** A report that doesn't arrive leaves the email marked sending, so it is tried a few times. */
async function report(path: string, body: unknown): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await api(path, { method: "POST", body: JSON.stringify(body) });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}
