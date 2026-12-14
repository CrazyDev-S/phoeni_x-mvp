/**
 * The background half of Outreach: sending the outbox from the person's own webmail.
 *
 * The server keeps the outbox and its pace: `POST /outreach/outbox/next` hands out
 * one email, already marked sending, so it can never go twice. This half opens it in
 * a tab of the person's Gmail or Outlook, has `sendInPage` write and send it there,
 * and reports how it went. No password or sign-in ever leaves the browser.
 *
 * It wakes on an alarm, at the moment the server says the next email is due, and
 * when the portal's Send asks it to (`lib/portal-answers`). One email at a time, in
 * one reused tab, closed once the outbox is empty.
 */
import { api, getSettings, toBase64 } from "./api";
import { OUTREACH_TAB_KEY } from "./constants";
import { loaded } from "./page";
import {
  composeUrl,
  onMailHost,
  PROVIDER_NAME,
  sendInPage,
  type PageFile,
  type Provider,
  type Sent,
} from "./webmail";

const BASE = "/api/v1/remote/outreach";
const POLL = "outreach";
const DUE = "outreach:due";
// More than one per wake only when several mailboxes are due at once.
const PER_WAKE = 5;
// After the last Send, before the tab closes: a provider's "undo send" holds the email in the page.
const UNDO_MS = 12_000;

interface OutboxItem {
  contact_id: string;
  mailbox_id: string;
  provider: Provider;
  from_email: string;
  to: string;
  subject: string;
  body: string;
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

/** What the webmail page says while it sends. */
export interface OutreachMessage {
  type: "outreach:alive" | "outreach:pressed";
}

// The page says so just before it presses Send: a window that then closes itself has sent.
let pressed = false;
// One send at a time: they share the tab.
let queue: Promise<unknown> = Promise.resolve();
const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
};

export function installOutreach(): void {
  const poll = () => chrome.alarms.create(POLL, { periodInMinutes: 5 });
  chrome.runtime.onInstalled.addListener(poll);
  chrome.runtime.onStartup.addListener(poll);
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === POLL || alarm.name === DUE) void sendDue();
  });
  chrome.runtime.onMessage.addListener((message: OutreachMessage) => {
    // outreach:alive only wakes the worker.
    if (message?.type === "outreach:pressed") pressed = true;
    return false;
  });
}

/** Every email due now, one after another, then an alarm for when the next one is. */
export function sendDue(): Promise<void> {
  return exclusive(async () => {
    if (!(await getSettings()).token) return;
    let justSent = false;
    for (let i = 0; i < PER_WAKE; i++) {
      const next = await api<OutboxNext>(`${BASE}/outbox/next`, {
        method: "POST",
      }).catch(() => null);
      if (!next) return;
      if (!next.item) {
        if (next.wait_seconds) {
          chrome.alarms.create(DUE, {
            when: Date.now() + next.wait_seconds * 1000,
          });
        } else {
          if (justSent)
            await new Promise((resolve) => setTimeout(resolve, UNDO_MS));
          await closeTab();
        }
        return;
      }
      const { item } = next;
      const sent = await send(
        item.provider,
        item.from_email,
        item.to,
        item.subject,
        item.body,
        () => resume(item.contact_id),
      );
      await report(`${BASE}/contacts/${item.contact_id}/delivery`, sent);
      justSent = sent.outcome === "sent";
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
        "PhoeniX sends outreach emails from this mailbox, with the resume attached like this file.",
      ),
    });
    const result = await send(
      mailbox.provider,
      mailbox.email,
      mailbox.email,
      "PhoeniX outreach: test email",
      "This is a test from PhoeniX.\n\nOutreach emails will go out from this mailbox like this one, from your own browser, with your resume attached.",
      file,
    );
    const sent = result.outcome === "sent";
    await report(`${BASE}/mailboxes/${mailbox.id}/tested`, {
      sent,
      problem: result.problem,
    });
    if (sent) await new Promise((resolve) => setTimeout(resolve, UNDO_MS));
    await closeTab();
    return { sent, problem: result.problem };
  });
}

async function send(
  provider: Provider,
  from: string,
  to: string,
  subject: string,
  body: string,
  attachment: () => Promise<PageFile>,
): Promise<Sent> {
  const name = PROVIDER_NAME[provider];
  let file: PageFile;
  try {
    file = await attachment();
  } catch {
    return {
      outcome: "temporary",
      problem: "Couldn't fetch the resume to attach.",
    };
  }
  const tabId = await composeTab(composeUrl(provider, from, to, subject));
  // Signed out, the page goes to a sign-in: at once, or only once it has loaded.
  const signedOut = async () =>
    !onMailHost(
      provider,
      (await chrome.tabs.get(tabId).catch(() => null))?.url,
    );
  const who = provider === "gmail" ? ` as ${from}` : "";
  const signIn: Sent = {
    outcome: "mailbox",
    problem: `Sign in to ${name}${who} in this browser, then send again.`,
  };
  if (await signedOut()) return signIn;
  pressed = false;
  let result: Sent | undefined;
  let failure = "";
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      func: sendInPage,
      args: [{ name, to, subject, body, file }],
    });
    result = frame?.result as Sent | undefined;
  } catch (error) {
    failure = ` (${(error as Error).message})`;
  }
  // A compose window that closes itself once it has sent ends the script with no answer.
  if (result?.outcome === "sent" || (!result && pressed))
    return { outcome: "sent", problem: "" };
  if (await signedOut()) return signIn;
  return (
    result ?? {
      outcome: "mailbox",
      problem: `Couldn't work in ${name}'s page${failure}.`,
    }
  );
}

/** The contact's resume as the server renders it for the list, in the list's look. */
async function resume(contactId: string): Promise<PageFile> {
  const { apiBase, token } = await getSettings();
  const res = await fetch(
    `${apiBase}${BASE}/contacts/${contactId}/attachment`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) throw new Error(`attachment ${res.status}`);
  const named = /filename\*=UTF-8''([^;]+)/i.exec(
    res.headers.get("Content-Disposition") ?? "",
  );
  const blob = await res.blob();
  return {
    name: named ? decodeURIComponent(named[1]) : "Resume.pdf",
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

/** The one tab outreach works in: reused while the outbox runs, pinned and in the background. */
async function composeTab(url: string): Promise<number> {
  const stored = (await chrome.storage.session.get(OUTREACH_TAB_KEY))[
    OUTREACH_TAB_KEY
  ] as number | undefined;
  const open =
    stored === undefined
      ? null
      : await chrome.tabs.get(stored).catch(() => null);
  if (open?.id !== undefined) {
    const tabId = open.id;
    await loaded(tabId, () => chrome.tabs.update(tabId, { url }));
    return tabId;
  }
  const tab = await chrome.tabs.create({ url, active: false, pinned: true });
  if (tab.id === undefined) throw new Error("no tab");
  await chrome.storage.session.set({ [OUTREACH_TAB_KEY]: tab.id });
  await loaded(tab.id);
  return tab.id;
}

async function closeTab(): Promise<void> {
  const stored = (await chrome.storage.session.get(OUTREACH_TAB_KEY))[
    OUTREACH_TAB_KEY
  ] as number | undefined;
  if (stored === undefined) return;
  await chrome.storage.session.remove(OUTREACH_TAB_KEY);
  await chrome.tabs.remove(stored).catch(() => undefined);
}
