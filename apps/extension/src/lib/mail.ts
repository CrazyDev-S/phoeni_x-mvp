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
 * On the user's schedule (every 1, 10 or 30 minutes, or never on its own; the
 * server says which with every answer) it reads every Gmail and Outlook tab in
 * this browser, clicking nothing, and tells the server which accounts are open
 * here and whether each can write (`sync`). The server matches them to the
 * registered mailboxes, and the portal, in any browser or the desktop app,
 * offers the others to register. It also syncs when the browser starts and
 * when a webmail tab finishes loading. And it syncs the moment the server says
 * "look" on this browser's live line (`lib/mail-line`): a test asked for, an
 * email queued or "Check now", from wherever the portal is open. A test then
 * comes back here when this browser has its mailbox ready, and an email goes
 * at once. It sends at the moment the server says the next one is due. One
 * email at a time.
 */
import { api, getSettings, toBase64 } from "./api";
import { loaded } from "./page";
import {
  accountOf,
  MAIL_TAB_URLS,
  PROVIDER_NAME,
  providerOf,
  readInPage,
  sendInPage,
  type PageAccount,
  type PageFile,
  type Provider,
  type Sent,
} from "./webmail";

const BASE = "/api/v1/shared/email";
const SYNC = "mail";
const DUE = "mail:due";
// This browser's own id, for the server to tell its word from another browser's.
const BROWSER_KEY = "mailBrowser";
// More than one per wake only when several mailboxes are due at once.
const PER_WAKE = 5;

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

interface SyncOut {
  tests: TestMailbox[];
  send: boolean;
  /** Minutes until this browser checks again on its own; 0: only when asked. */
  every_minutes: number;
}

/** A webmail account open in a tab here, as the server hears of it. */
interface OpenAccount extends Omit<PageAccount, "state"> {
  provider: Provider;
  state: PageAccount["state"] | "asleep";
}

// One tab per account goes to the server: the one most able to send.
const RANK: Record<OpenAccount["state"], number> = {
  ready: 3,
  asleep: 2,
  "signed-out": 1,
  changed: 0,
};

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
  // The browser started, or the extension was installed or updated: say what is open, and learn the schedule.
  chrome.runtime.onStartup.addListener(() => void sync());
  chrome.runtime.onInstalled.addListener(() => void sync());
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SYNC) void sync();
    if (alarm.name === DUE) void sendDue();
  });
  // A webmail tab opened or loaded: it says so (its page is read once drawn), and what waited for it can go.
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.status === "complete" && providerOf(tab.url)) void sync();
  });
  chrome.runtime.onMessage.addListener(
    (message: { type?: string; ms?: number }, _sender, reply) => {
      if (message?.type === "mail:pressed") pressed = true;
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
async function mailTabs(): Promise<MailTab[]> {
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

// One sync at a time; each asked for runs, after the one before it.
let syncing: Promise<void> = Promise.resolve();

/**
 * The accounts open in this browser, told to the server; then the tests and
 * the emails that wait for this browser, set going.
 */
export function sync(): Promise<void> {
  const run = syncing.then(look, look);
  syncing = run.catch(() => undefined);
  return run;
}

async function look(): Promise<void> {
  if (!(await getSettings()).token) return;
  const out = await api<SyncOut>(`${BASE}/sync`, {
    method: "POST",
    body: JSON.stringify({
      browser: await thisBrowser(),
      accounts: await openAccounts(),
    }),
  });
  await schedule(out.every_minutes);
  for (const mailbox of out.tests) void test(mailbox);
  if (out.send) void sendDue();
}

/**
 * The check on its own, as often as the user chose in the portal; none for 0.
 * Made again only when the period changed: making it again restarts its count.
 */
async function schedule(minutes: number): Promise<void> {
  const alarm = await chrome.alarms.get(SYNC);
  if (!minutes) {
    if (alarm) await chrome.alarms.clear(SYNC);
  } else if (alarm?.periodInMinutes !== minutes) {
    await chrome.alarms.create(SYNC, {
      delayInMinutes: minutes,
      periodInMinutes: minutes,
    });
  }
}

/** Every account open in a webmail tab here, once each, at its best tab. */
async function openAccounts(): Promise<OpenAccount[]> {
  const best = new Map<string, OpenAccount>();
  for (const account of await Promise.all((await mailTabs()).map(read))) {
    const key = `${account.provider}:${account.email ?? ""}`;
    const had = best.get(key);
    if (!had || RANK[account.state] > RANK[had.state]) best.set(key, account);
  }
  return [...best.values()];
}

/** One tab read, never clicked: whose it is, and whether it can write a new message. */
async function read(tab: MailTab): Promise<OpenAccount> {
  const { provider } = tab;
  const name = PROVIDER_NAME[provider];
  // A tab the browser rested has no page to read; Gmail's title still names its account.
  if (tab.discarded)
    return tab.email
      ? {
          provider,
          email: tab.email,
          name: "",
          state: "ready",
          detail: "The browser rested its tab; it wakes to send.",
        }
      : {
          provider,
          email: null,
          name: "",
          state: "asleep",
          detail: `The browser rested ${name}'s tab. Show it once to check.`,
        };
  try {
    // A tab still navigating has no page to read yet: it is read once loaded.
    await loaded(tab.tabId);
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.tabId },
      func: readInPage,
      args: [{ provider, name }],
    });
    const page = frame?.result as PageAccount | undefined;
    if (page) return { provider, ...page, email: page.email ?? tab.email };
  } catch {
    // The tab is navigating, or closed meanwhile.
  }
  return {
    provider,
    email: tab.email,
    name: "",
    state: "changed",
    detail: `Couldn't read ${name}'s page. Try again in a moment.`,
  };
}

/** This browser, as the portal names it: "Chrome on Windows". */
export async function thisBrowser(): Promise<{ key: string; label: string }> {
  const stored = (await chrome.storage.local.get(BROWSER_KEY))[BROWSER_KEY] as
    string | undefined;
  const key = stored ?? crypto.randomUUID();
  if (!stored) await chrome.storage.local.set({ [BROWSER_KEY]: key });
  const agent = (
    navigator as Navigator & {
      userAgentData?: { brands: { brand: string }[]; platform: string };
    }
  ).userAgentData;
  const brand =
    agent?.brands
      .map((b) => b.brand.replace(/^(Google|Microsoft) /, ""))
      .find((b) => b !== "Chromium" && !/not.?a.?brand/i.test(b)) ?? "Chrome";
  return {
    key,
    label: agent?.platform ? `${brand} on ${agent.platform}` : brand,
  };
}

/** Every email due now, one after another, then an alarm for when the next one is. */
function sendDue(): Promise<void> {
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
function test(mailbox: TestMailbox): Promise<void> {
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
    // The server holds the mailbox for a broken page, not for a tab that closed ("waiting").
    await report(`${BASE}/mailboxes/${mailbox.id}/tested`, result);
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
