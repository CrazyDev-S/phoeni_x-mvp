/**
 * Sending one email in the person's own webmail tab, as they would by hand:
 * Gmail, or Outlook on the web.
 *
 * `sendInPage` runs in a Gmail or Outlook tab the person already has open. It
 * presses Compose (New mail), types the address, the subject and the words
 * where the person would, attaches the file and presses Send, with a person's
 * pause between steps. Nothing here signs in and no tab is opened: the
 * browser's own session sends, in the tab that is already there.
 *
 * The page is theirs to change, so every step checks what it did and a step
 * that fails says which. A failure that is not about the recipient holds the
 * mailbox (`mailbox`): the email waits rather than being lost to a changed page.
 */

export type Provider = "gmail" | "outlook" | "office";

export const PROVIDER_NAME: Record<Provider, string> = {
  gmail: "Gmail",
  outlook: "Outlook.com",
  office: "Outlook",
};

// Where each provider's web app lives.
const MAIL_HOSTS: Record<Provider, string[]> = {
  gmail: ["mail.google.com"],
  outlook: ["outlook.live.com"],
  office: ["outlook.office.com", "outlook.office365.com"],
};

/** The tabs `chrome.tabs.query` finds every webmail in. */
export const MAIL_TAB_URLS = Object.values(MAIL_HOSTS).flatMap((hosts) =>
  hosts.map((host) => `https://${host}/*`),
);

export interface PageFile {
  name: string;
  mime: string;
  base64: string;
}

export interface PageJob {
  provider: Provider;
  name: string;
  /** The mailbox it goes from: Gmail's page must be signed in to it. */
  from: string;
  to: string;
  subject: string;
  body: string;
  file: PageFile | null;
}

export interface Sent {
  outcome: "sent" | "mailbox" | "waiting" | "temporary" | "failed";
  problem: string;
}

export function providerOf(url: string | undefined): Provider | null {
  try {
    const host = new URL(url ?? "").hostname;
    return (
      (Object.keys(MAIL_HOSTS) as Provider[]).find((p) =>
        MAIL_HOSTS[p].includes(host),
      ) ?? null
    );
  } catch {
    return null;
  }
}

/** The account a webmail tab is signed in to, when its title says (Gmail's: "Inbox - me@gmail.com - Gmail"). */
export function accountOf(title: string | undefined): string | null {
  return (
    /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(title ?? "")?.[0].toLowerCase() ?? null
  );
}

/**
 * Injected with `executeScript`, so it is self-contained: nothing from module scope.
 *
 * It waits through the extension's background (`mail:sleep`), not the page's
 * timers: Chrome lets a timer in a tab out of sight fire only once a minute,
 * and the webmail tab usually is out of sight.
 */
export async function sendInPage(job: PageJob): Promise<Sent> {
  const sleep = (ms: number) =>
    chrome.runtime
      .sendMessage({ type: "mail:sleep", ms })
      .catch(() => new Promise((resolve) => setTimeout(resolve, ms)));
  // A person's beat between one step and the next.
  const beat = () => sleep(400 + Math.random() * 700);
  const shown = (el: Element | null | undefined): el is HTMLElement =>
    !!el && el.getClientRects().length > 0;
  const until = async <T>(
    find: () => T | null | undefined | false,
    ms: number,
  ): Promise<T | null> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const found = find();
      if (found) return found;
      await sleep(250);
    }
    return null;
  };
  const held = (problem: string): Sent => ({ outcome: "mailbox", problem });
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const said = (el: Element) =>
    flat(
      `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("data-tooltip") ?? ""} ${el.getAttribute("title") ?? ""}`,
    );
  const area = (el: HTMLElement) => el.clientWidth * el.clientHeight;
  const press = (el: HTMLElement) => {
    for (const type of [
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]) {
      const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      el.dispatchEvent(
        new Kind(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 0,
        }),
      );
    }
  };
  // Typed in one go, so nothing the person does in this tab can land between the letters.
  const type = (field: HTMLElement, text: string) => {
    field.focus();
    if (field instanceof HTMLInputElement) field.select();
    else {
      const range = document.createRange();
      range.selectNodeContents(field);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    }
    document.execCommand("insertText", false, text);
  };
  const to = job.to.toLowerCase();
  const name = job.name;

  // 0. Gmail's tab says whose it is: it must be the mailbox's, or the email goes from someone else.
  if (job.provider === "gmail") {
    const from = job.from.toLowerCase();
    const theirs =
      document.title.toLowerCase().includes(from) ||
      [...document.querySelectorAll("[aria-label]")].some((el) =>
        (el.getAttribute("aria-label") ?? "").toLowerCase().includes(from),
      );
    if (!theirs)
      return held(
        `This Gmail tab is signed in to another account. Open Gmail as ${job.from} in this browser.`,
      );
  }

  // 1. A new message: Compose, or New mail. Its body is the new box to type in.
  const editors = () =>
    [...document.querySelectorAll<HTMLElement>('[contenteditable="true"]')]
      .filter(
        (box) =>
          shown(box) &&
          (box.getAttribute("role") === "textbox" ||
            box.getAttribute("aria-multiline") === "true"),
      )
      .sort((a, b) => area(b) - area(a));
  const already = new Set(editors());
  const fresh = () => editors().find((box) => !already.has(box));
  const gmailCompose = () => {
    // Gmail's own route to a new message, kept on whatever the tab shows.
    location.hash = `${location.hash.split("?")[0] || "#inbox"}?compose=new`;
  };
  const compose =
    job.provider === "gmail"
      ? document.querySelector<HTMLElement>('[gh="cm"]')
      : null;
  const button =
    (shown(compose) && compose) ||
    [...document.querySelectorAll<HTMLElement>('[role="button"], button')]
      .filter(shown)
      .find((el) =>
        /^(compose|new (mail|email|message))\b/i.test(
          said(el) || flat(el.innerText),
        ),
      );
  if (button) press(button);
  else if (job.provider === "gmail") gmailCompose();
  else
    return held(
      `Couldn't find ${name}'s New mail button. Its page may have changed.`,
    );
  let editor = await until(fresh, 15_000);
  if (!editor && button && job.provider === "gmail") {
    gmailCompose();
    editor = await until(fresh, 15_000);
  }
  if (!editor) return held(`${name}'s new message didn't open.`);

  // The new message's own window: the smallest box round its body with a field and a Send button.
  const sendButton = (within: HTMLElement) =>
    [...within.querySelectorAll<HTMLElement>('[role="button"], button')]
      .filter(shown)
      .map((el) => {
        const label = said(el);
        const rank = el.classList.contains("aoO")
          ? 3
          : /(ctrl|⌘)[-+ ]?enter/i.test(label)
            ? 2
            : /^send\b/i.test(label || el.innerText.trim())
              ? 1
              : 0;
        return { el, rank };
      })
      .filter((b) => b.rank > 0)
      .sort((a, b) => b.rank - a.rank)[0]?.el ?? null;
  const box = editor;
  const root = await until(() => {
    for (
      let el = box.parentElement;
      el && el !== document.body;
      el = el.parentElement
    ) {
      if (el.querySelector("input") && sendButton(el)) return el;
    }
    return null;
  }, 10_000);
  if (!root)
    return held(`Couldn't find the new message's Send button in ${name}.`);

  // 2. Who it's to and the subject: the fields above the body, To first, the subject last.
  const fields = [
    ...root.querySelectorAll<HTMLElement>('input, [contenteditable="true"]'),
  ].filter(
    (el) =>
      shown(el) &&
      !el.contains(box) &&
      !box.contains(el) &&
      (!(el instanceof HTMLInputElement) ||
        ["text", "email", "search"].includes(el.type)) &&
      el.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  const subject =
    root.querySelector<HTMLInputElement>('input[name="subjectbox"]') ??
    [...fields]
      .reverse()
      .find((el): el is HTMLInputElement => el instanceof HTMLInputElement) ??
    null;
  const recipient = fields.find((el) => el !== subject) ?? null;
  if (!recipient || !subject)
    return held(`Couldn't find the To and Subject fields in ${name}.`);

  await beat();
  type(recipient, job.to);
  await beat();
  // Leaving the field makes the address a recipient, as moving on to the subject does for a person.
  subject.focus();
  if (
    !(await until(
      () =>
        root.innerHTML.toLowerCase().includes(to) ||
        (recipient instanceof HTMLInputElement &&
          recipient.value.toLowerCase().includes(to)),
      5_000,
    ))
  ) {
    return held(`Couldn't put the address in ${name}'s To field.`);
  }
  type(subject, job.subject);
  if (subject.value !== job.subject)
    return held(`Couldn't write the subject in ${name}.`);

  // 3. The words, typed where the person would: above any signature already there.
  await beat();
  const signed = flat(box.innerText).length > 0;
  box.focus();
  const start = document.createRange();
  start.setStart(box, 0);
  start.collapse(true);
  getSelection()?.removeAllRanges();
  getSelection()?.addRange(start);
  job.body.split("\n").forEach((line, i) => {
    if (i > 0) document.execCommand("insertParagraph");
    if (line) document.execCommand("insertText", false, line);
  });
  if (signed) document.execCommand("insertParagraph");
  const want = flat(job.body);
  const typed = flat(box.innerText);
  if (!typed.includes(want.slice(0, 60)) || !typed.includes(want.slice(-60))) {
    return held(`Couldn't write the email into ${name}.`);
  }

  // 4. The file: the message's own file box, else dropped on it; given time to upload.
  if (job.file) {
    await beat();
    const bytes = Uint8Array.from(atob(job.file.base64), (c) =>
      c.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([bytes], job.file.name, { type: job.file.mime }),
    );
    const stem = job.file.name.replace(/\.[^.]+$/, "");
    // Only this message counts: the inbox around it may name the same file.
    const attached = () => root.innerText.includes(stem);
    const fileBox = (within: ParentNode) =>
      [...within.querySelectorAll<HTMLInputElement>('input[type="file"]')].find(
        (input) => !/image/i.test(input.accept),
      );
    const give = async (input: HTMLInputElement | undefined) => {
      if (!input) return false;
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return Boolean(await until(attached, 8_000));
    };
    let done = await give(fileBox(root));
    if (!done) {
      for (const kind of ["dragenter", "dragover", "drop"]) {
        box.dispatchEvent(
          new DragEvent(kind, {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          }),
        );
      }
      done = Boolean(await until(attached, 20_000));
    }
    // The page's shared file box serves whichever message is open: only when this one is the only one.
    if (!done && already.size === 0) done = await give(fileBox(document));
    if (!done) return held(`Couldn't attach ${job.file.name} in ${name}.`);
    await until(
      () => ![...root.querySelectorAll('[role="progressbar"]')].some(shown),
      60_000,
    );
  }

  // 5. Send: its Send button, or Ctrl+Enter where the button can't be told apart (another language).
  await sleep(800 + Math.random() * 900);
  const send = sendButton(root);
  const shortcut = () => {
    box.focus();
    const mac = /mac/i.test(navigator.platform);
    for (const kind of ["keydown", "keyup"]) {
      box.dispatchEvent(
        new KeyboardEvent(kind, {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          ctrlKey: !mac,
          metaKey: mac,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  };
  const open = () => box.isConnected && shown(box);
  // Told before pressing: should the page go elsewhere on sending, this script ends with it.
  await chrome.runtime
    .sendMessage({ type: "mail:pressed" })
    .catch(() => undefined);
  if (send) press(send);
  else shortcut();
  let gone = await until(() => !open(), 15_000);
  if (!gone && send) {
    shortcut();
    gone = await until(() => !open(), 10_000);
  }
  if (gone) return { outcome: "sent", problem: "" };

  // Still open: the page says why, in an alert of its own or one in the message.
  const why = flat(
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="alertdialog"], [role="alert"], [role="dialog"]',
      ),
    ]
      .filter((el) => shown(el) && !el.contains(root) && !el.contains(box))
      .map((el) => el.innerText)
      .join(" "),
  ).slice(0, 240);
  if (why.toLowerCase().includes(to))
    return {
      outcome: "failed",
      problem: `${name} refused the address: ${why}`,
    };
  return held(
    why
      ? `${name} didn't send it: ${why}`
      : `${name}'s Send button didn't send. Its page may have changed.`,
  );
}

/** How a webmail page stands for a mailbox, as `probeInPage` reads it. */
export interface Probe {
  state: "ready" | "other-account" | "signed-out" | "changed";
  detail: string;
}

/**
 * Injected with `executeScript`, so it is self-contained. It only looks, and
 * clicks nothing: is the page signed in, as the mailbox, with the button for a
 * new message where sending looks for it?
 */
export function probeInPage(job: {
  provider: Provider;
  name: string;
  from: string;
}): Probe {
  const shown = (el: Element | null | undefined): el is HTMLElement =>
    !!el && el.getClientRects().length > 0;
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const said = (el: Element) =>
    flat(
      `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("data-tooltip") ?? ""} ${el.getAttribute("title") ?? ""}`,
    );
  const buttons = [
    ...document.querySelectorAll<HTMLElement>('[role="button"], button, a'),
  ].filter(shown);
  const from = job.from.toLowerCase();
  const compose =
    (job.provider === "gmail" && shown(document.querySelector('[gh="cm"]'))) ||
    buttons.some((el) =>
      /^(compose|new (mail|email|message))\b/i.test(
        said(el) || flat(el.innerText),
      ),
    );
  if (!compose) {
    const signIn = buttons.some((el) =>
      /^sign in\b/i.test(flat(el.innerText) || said(el)),
    );
    return signIn
      ? {
          state: "signed-out",
          detail: `${job.name} is open but signed out. Sign in as ${job.from}.`,
        }
      : {
          state: "changed",
          detail: `${job.name} is open, but its New mail button isn't where PhoeniX looks. It may still be loading, or its page changed.`,
        };
  }
  const named =
    document.title.toLowerCase().includes(from) ||
    [...document.querySelectorAll("[aria-label]")].some((el) =>
      (el.getAttribute("aria-label") ?? "").toLowerCase().includes(from),
    );
  if (named)
    return {
      state: "ready",
      detail: `Signed in as ${job.from}, ready to send.`,
    };
  if (job.provider === "gmail") {
    const account = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(document.title)?.[0];
    return {
      state: "other-account",
      detail: `This Gmail tab is signed in to ${account ?? "another account"}. Open Gmail as ${job.from}.`,
    };
  }
  // Outlook's page may name its account nowhere PhoeniX can read.
  return {
    state: "ready",
    detail: `${job.name} is open and signed in. Its page doesn't say which account, so check it is ${job.from}.`,
  };
}
