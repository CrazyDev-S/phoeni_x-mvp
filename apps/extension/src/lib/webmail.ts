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
 * Each step waits only for what the page shows it needs (the message open, the
 * address taken, the file uploaded, Send ready), never for a set time: an
 * email is written and sent in a few seconds.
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
      await sleep(100);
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
  const before = (el: Element, mark: Element) =>
    !el.contains(mark) &&
    Boolean(
      el.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  // A line a person types in: a text box, or an editable line that isn't the body.
  const typable = (el: HTMLElement) =>
    !box.contains(el) &&
    (el instanceof HTMLInputElement
      ? ["text", "email", "search"].includes(el.type)
      : el.isContentEditable);
  // The subject line: Gmail's names itself; elsewhere it is the last text box above the body.
  const subjectIn = (within: HTMLElement) =>
    within.querySelector<HTMLInputElement>('input[name="subjectbox"]') ??
    [...within.querySelectorAll<HTMLInputElement>("input")]
      .filter((el) => shown(el) && typable(el) && before(el, box))
      .pop() ??
    null;
  // The new message's own window: the smallest box round its body holding a subject
  // line and a Send button. Not merely any input: the window keeps hidden ones
  // (Gmail's draft and compose ids) by the body, well inside the To and Subject lines.
  const root = await until(() => {
    for (
      let el = box.parentElement;
      el && el !== document.body;
      el = el.parentElement
    ) {
      if (subjectIn(el) && sendButton(el)) return el;
    }
    return null;
  }, 10_000);
  if (!root)
    return held(
      `Couldn't find the new message's Subject line and Send button in ${name}.`,
    );
  const subject = subjectIn(root)!;

  // 2. Who it's to: Gmail's own To line, else the first line above the subject.
  const toLine = () =>
    (job.provider === "gmail"
      ? root.querySelector<HTMLElement>(
          'div[name="to"] input, textarea[name="to"]',
        )
      : null) ??
    [
      ...root.querySelectorAll<HTMLElement>('input, [contenteditable="true"]'),
    ].find(
      (el) => el !== subject && shown(el) && typable(el) && before(el, subject),
    ) ??
    null;
  let recipient = toLine();
  if (!shown(recipient)) {
    // Folded away (Gmail shows only "Recipients" once the line loses focus): opened
    // as a person would, by clicking the row just above the subject.
    const row = [...root.querySelectorAll<HTMLElement>("[tabindex]")]
      .filter(
        (el) =>
          el.tabIndex >= 0 &&
          shown(el) &&
          before(el, subject) &&
          !el.matches('button, a, input, [role="button"]'),
      )
      .pop();
    if (row) {
      press(row);
      row.focus();
    }
    recipient = await until(() => {
      const line = toLine();
      return shown(line) ? line : null;
    }, 3_000);
  }
  if (!recipient) return held(`Couldn't find the To line in ${name}.`);

  type(recipient, job.to);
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

  // 5. Send: its Send button once the page lets it be pressed, or Ctrl+Enter where
  // the button can't be told apart (another language).
  const enabled = (el: HTMLElement | null) =>
    el &&
    el.getAttribute("aria-disabled") !== "true" &&
    !(el as HTMLButtonElement).disabled
      ? el
      : null;
  const send =
    (await until(() => enabled(sendButton(root)), 3_000)) ?? sendButton(root);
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

/** The account a webmail tab is signed in to, as `readInPage` reads its page. */
export interface PageAccount {
  /** Null when the page doesn't say (Outlook may not). */
  email: string | null;
  /** The person's name on the account: the sender's name to start from. */
  name: string;
  state: "ready" | "signed-out" | "changed";
  detail: string;
}

/**
 * Injected with `executeScript`, so it is self-contained. It only looks, and
 * clicks nothing: which account is the page signed in to, under what name, and
 * is the button for a new message where sending looks for it?
 *
 * A webmail app draws itself for seconds after its tab says it has loaded, so
 * the page is watched until it shows one way or the other (a New mail button,
 * or Sign in), and only a page that shows neither by then counts as changed.
 * It waits through the extension's background, as `sendInPage` does: a tab out
 * of sight has its own timers slowed.
 */
export async function readInPage(job: {
  provider: Provider;
  name: string;
}): Promise<PageAccount> {
  const sleep = (ms: number) =>
    chrome.runtime
      .sendMessage({ type: "mail:sleep", ms })
      .catch(() => new Promise((resolve) => setTimeout(resolve, ms)));
  const shown = (el: Element | null | undefined): el is HTMLElement =>
    !!el && el.getClientRects().length > 0;
  const flat = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/g, " ").trim();
  const said = (el: Element) =>
    flat(
      `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("data-tooltip") ?? ""} ${el.getAttribute("title") ?? ""}`,
    );
  const ADDRESS = /[\w.+-]+@[\w-]+(\.[\w-]+)+/;
  const address = (text: string | null | undefined) =>
    ADDRESS.exec(text ?? "")?.[0].toLowerCase() ?? null;
  // Only a whole label that is an address: a folder pane's account, never a sender in a list.
  const only = (text: string | null | undefined) => {
    const found = flat(text);
    return ADDRESS.exec(found)?.[0] === found ? found.toLowerCase() : null;
  };
  // Whether the page can write a new message, says it is signed out, or neither yet.
  const looks = (): "ready" | "signed-out" | null => {
    const buttons = [
      ...document.querySelectorAll<HTMLElement>('[role="button"], button, a'),
    ].filter(shown);
    const compose =
      (job.provider === "gmail" &&
        shown(document.querySelector('[gh="cm"]'))) ||
      buttons.some((el) =>
        /^(compose|new (mail|email|message))\b/i.test(
          said(el) || flat(el.innerText),
        ),
      );
    if (compose) return "ready";
    return buttons.some((el) =>
      /^sign in\b/i.test(flat(el.innerText) || said(el)),
    )
      ? "signed-out"
      : null;
  };
  const DETAIL: Record<PageAccount["state"], string> = {
    ready: "Signed in and able to write.",
    "signed-out": `${job.name} is open but signed out.`,
    changed: `${job.name} is open, but its New mail button isn't where PhoeniX looks. Its page may have changed.`,
  };

  // Only a page still drawing itself is waited for: up to 15 s from its start,
  // so a tab open a while (an Outlook calendar, say) is read once and never holds the others up.
  let seen = looks();
  for (
    const end = Date.now() + Math.max(0, 15_000 - performance.now());
    !seen && Date.now() < end;
  ) {
    await sleep(500);
    seen = looks();
  }
  const state: PageAccount["state"] = seen ?? "changed";

  // Read once the page has drawn itself: its account button comes with the rest.
  let email: string | null;
  let name: string;
  if (job.provider === "gmail") {
    // The title: "Inbox (3) - me@gmail.com - Gmail". The account button: "Google Account: Jane Smith (me@gmail.com)".
    const label =
      document
        .querySelector('a[href*="accounts.google.com/SignOutOptions"]')
        ?.getAttribute("aria-label") ?? "";
    email = address(document.title) ?? address(label);
    const before = flat(label.split("(")[0]);
    name = /[:：]/.test(before)
      ? flat(before.split(/[:：]/).slice(1).join(":"))
      : "";
  } else {
    // The account manager names the person; its card, once drawn, and the folder pane's root, the address.
    const me = document.querySelector(
      "#O365_MainLink_Me, #mectrl_main_trigger",
    );
    email =
      only(
        document.querySelector("#mectrl_currentAccount_secondary")?.textContent,
      ) ??
      [...document.querySelectorAll('[role="treeitem"]')]
        .map(
          (el) =>
            only(el.getAttribute("title")) ??
            only(el.getAttribute("aria-label")),
        )
        .find(Boolean) ??
      null;
    name =
      flat(
        document.querySelector("#mectrl_currentAccount_primary")?.textContent,
      ) ||
      flat(me?.getAttribute("aria-label")).replace(
        /^account manager for\s*/i,
        "",
      );
  }

  return { email, name, state, detail: DETAIL[state] };
}
