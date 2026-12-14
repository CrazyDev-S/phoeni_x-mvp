/**
 * Sending one email from the person's own webmail: Gmail, or Outlook on the web.
 *
 * The compose page opens with the recipient and subject already in it, from each
 * provider's own compose link. `sendInPage` then writes the body where the person
 * would type it, attaches the file and presses Send. Nothing here signs in: the
 * browser's own session does, so a mailbox works where its person is signed in.
 *
 * The page is theirs to change, so every step checks what it did and a step that
 * fails says which. A failure that is not about the recipient holds the mailbox
 * (`mailbox`): the email waits rather than being lost to a changed page.
 */

export type Provider = "gmail" | "outlook" | "office";

export const PROVIDER_NAME: Record<Provider, string> = {
  gmail: "Gmail",
  outlook: "Outlook.com",
  office: "Outlook",
};

// Where each provider's compose page lives; anywhere else means signed out.
const MAIL_HOSTS: Record<Provider, string[]> = {
  gmail: ["mail.google.com"],
  outlook: ["outlook.live.com"],
  office: ["outlook.office.com", "outlook.office365.com"],
};

export interface PageFile {
  name: string;
  mime: string;
  base64: string;
}

export interface PageJob {
  name: string;
  to: string;
  subject: string;
  body: string;
  file: PageFile | null;
}

export interface Sent {
  outcome: "sent" | "mailbox" | "temporary" | "failed";
  problem: string;
}

export function composeUrl(
  provider: Provider,
  from: string,
  to: string,
  subject: string,
): string {
  const query = (params: Record<string, string>) =>
    Object.entries(params)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
  switch (provider) {
    case "gmail":
      // authuser picks the account when several are signed in, and asks for it when none is.
      return `https://mail.google.com/mail/?${query({ authuser: from, view: "cm", fs: "1", to, su: subject })}`;
    case "outlook":
      return `https://outlook.live.com/mail/0/deeplink/compose?${query({ to, subject })}`;
    case "office":
      return `https://outlook.office.com/mail/deeplink/compose?${query({ to, subject })}`;
  }
}

export function onMailHost(
  provider: Provider,
  url: string | undefined,
): boolean {
  try {
    return MAIL_HOSTS[provider].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

/**
 * Injected with `executeScript`, so it is self-contained: nothing from module scope.
 * It pings the background every few seconds, which keeps the service worker awake
 * while it waits on the page.
 */
export async function sendInPage(job: PageJob): Promise<Sent> {
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const ping = (type: string) =>
    chrome.runtime.sendMessage({ type }).catch(() => undefined);
  const shown = (el: Element | null | undefined): el is HTMLElement =>
    !!el && el.getClientRects().length > 0;
  const until = async <T>(
    find: () => T | null | undefined | false,
    ms: number,
  ): Promise<T | null> => {
    const end = Date.now() + ms;
    for (let i = 0; Date.now() < end; i++) {
      const found = find();
      if (found) return found;
      if (i % 10 === 0) void ping("outreach:alive");
      await sleep(300);
    }
    return null;
  };
  const held = (problem: string): Sent => ({ outcome: "mailbox", problem });
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();

  // 1. The compose window: its body is the largest box to type in.
  const editor = await until(() => {
    const boxes = [
      ...document.querySelectorAll<HTMLElement>('[contenteditable="true"]'),
    ].filter(
      (box) =>
        shown(box) &&
        (box.getAttribute("role") === "textbox" ||
          box.getAttribute("aria-multiline") === "true"),
    );
    return boxes.sort(
      (a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
    )[0];
  }, 45_000);
  if (!editor)
    return held(
      `${job.name}'s compose window didn't open. Check you're signed in to ${job.name} in this browser.`,
    );
  const to = job.to.toLowerCase();
  if (
    !(await until(
      () => document.documentElement.innerHTML.toLowerCase().includes(to),
      10_000,
    ))
  ) {
    return held(
      `${job.name} didn't put the recipient in from its compose link.`,
    );
  }
  if (
    !(await until(
      () =>
        [...document.querySelectorAll("input")].some(
          (input) => input.value === job.subject,
        ),
      10_000,
    ))
  ) {
    return held(`${job.name} didn't put the subject in from its compose link.`);
  }

  // 2. The body, typed where the person would, above any signature already there.
  const signed = flat(editor.innerText).length > 0;
  editor.focus();
  const range = document.createRange();
  range.setStart(editor, 0);
  range.collapse(true);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  job.body.split("\n").forEach((line, i) => {
    if (i > 0) document.execCommand("insertParagraph");
    if (line) document.execCommand("insertText", false, line);
  });
  if (signed) document.execCommand("insertParagraph");
  const want = flat(job.body);
  const typed = flat(editor.innerText);
  if (!typed.includes(want.slice(0, 60)) || !typed.includes(want.slice(-60))) {
    return held(`Couldn't write the email into ${job.name}.`);
  }

  // 3. The file, through the page's own file box or dropped on the email, then given time to upload.
  if (job.file) {
    const bytes = Uint8Array.from(atob(job.file.base64), (c) =>
      c.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([bytes], job.file.name, { type: job.file.mime }),
    );
    const stem = job.file.name.replace(/\.[^.]+$/, "");
    const attached = () => document.body.innerText.includes(stem);
    const input = [
      ...document.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    ].find((box) => !/image/i.test(box.accept));
    let done = false;
    if (input) {
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      done = Boolean(await until(attached, 8_000));
    }
    if (!done) {
      for (const type of ["dragenter", "dragover", "drop"]) {
        editor.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          }),
        );
      }
      done = Boolean(await until(attached, 20_000));
    }
    if (!done) return held(`Couldn't attach ${job.file.name} in ${job.name}.`);
    await until(
      () => ![...document.querySelectorAll('[role="progressbar"]')].some(shown),
      60_000,
    );
    await sleep(1500);
  }

  // 4. Send: its Send button, or Ctrl+Enter where the button can't be told apart (another language).
  const button = [
    ...document.querySelectorAll<HTMLElement>('[role="button"], button'),
  ]
    .filter(shown)
    .map((el) => {
      const label = flat(
        `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("data-tooltip") ?? ""} ${el.getAttribute("title") ?? ""}`,
      );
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
    .sort((a, b) => b.rank - a.rank)[0]?.el;
  const shortcut = () => {
    editor.focus();
    const mac = /mac/i.test(navigator.platform);
    for (const type of ["keydown", "keyup"]) {
      editor.dispatchEvent(
        new KeyboardEvent(type, {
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
  const open = () => editor.isConnected && shown(editor);
  // Told before pressing: a compose window that closes itself on sending ends this script.
  await ping("outreach:pressed");
  if (button) {
    for (const type of [
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]) {
      const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      button.dispatchEvent(
        new Kind(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 0,
        }),
      );
    }
  } else {
    shortcut();
  }
  let gone = await until(() => !open(), 15_000);
  if (!gone && button) {
    shortcut();
    gone = await until(() => !open(), 10_000);
  }
  if (gone) return { outcome: "sent", problem: "" };

  const said = flat(
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="alertdialog"], [role="alert"], [role="dialog"]',
      ),
    ]
      .filter(shown)
      .map((box) => box.innerText)
      .join(" "),
  ).slice(0, 240);
  if (said.toLowerCase().includes(to))
    return {
      outcome: "failed",
      problem: `${job.name} refused the address: ${said}`,
    };
  return held(
    said
      ? `${job.name} didn't send it: ${said}`
      : `${job.name}'s Send button didn't send. Its page may have changed.`,
  );
}
