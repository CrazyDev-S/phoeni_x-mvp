/**
 * The scan and fill engine for the server's embedded browser.
 *
 * Auto apply drives the same forms the side panel does, so it runs the same
 * code: this file bundles it (npm run page-engine) into one script the backend
 * injects, plus the three things only an unattended run has to see - what is on
 * the page to press, what the form is complaining about, and whether it went.
 */
import { fillAll } from "./entrypoints/fill";
import { scanFrame } from "./entrypoints/scan";

const PRESSABLE =
  "button,input:not([type=hidden]),select,textarea,a[role=button],[role=button],[role=radio],[role=checkbox],[role=combobox],[role=option]";
/** Human checks belong to the person. They are never listed, so never pressed. */
const HUMAN_CHECK = ".g-recaptcha,.h-captcha,.cf-turnstile,[class*=captcha i],[id*=captcha i]";

const squash = (text: string | null | undefined, max: number) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function shown(el: Element): boolean {
  const box = el.getBoundingClientRect();
  return box.width > 3 && box.height > 3 && el.checkVisibility({ checkVisibilityCSS: true });
}

/** The question a control belongs to: the nearest block that says more than it does. */
function questionOf(el: Element): string {
  const own = squash((el as HTMLElement).innerText, 200);
  let node = el.parentElement;
  for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
    const text = squash(node.innerText, 260);
    if (text.length > own.length + 3) return text;
  }
  return "";
}

function elements() {
  document.querySelectorAll("[data-ra-el]").forEach((el) => el.removeAttribute("data-ra-el"));
  return Array.from(document.querySelectorAll(PRESSABLE))
    .filter((el) => shown(el) && !el.closest(HUMAN_CHECK))
    .slice(0, 140)
    .map((el, n) => {
      el.setAttribute("data-ra-el", String(n));
      const input = el as HTMLInputElement;
      return {
        n,
        kind: el.getAttribute("role") ?? (el.tagName === "INPUT" ? `input:${input.type}` : el.tagName.toLowerCase()),
        text: squash(el.getAttribute("aria-label") || (el as HTMLElement).innerText || input.placeholder, 90),
        value: input.type === "checkbox" || input.type === "radio" ? String(input.checked) : squash(input.value, 60),
        pressed: el.getAttribute("aria-pressed") ?? el.getAttribute("aria-checked") ?? "",
        question: questionOf(el),
        invalid: el.getAttribute("aria-invalid") === "true" || el.matches(":user-invalid"),
      };
    });
}

/** What the form says is wrong, as it shows it. */
function problems(): string[] {
  const found = new Set<string>();
  for (const el of document.querySelectorAll('[role=alert],[class*=error i],[id*=error i],[aria-invalid=true],:user-invalid')) {
    if (!shown(el) || el.closest(HUMAN_CHECK) || el.matches("form,body,main")) continue;
    const text = squash((el as HTMLElement).innerText, 160) || squash(questionOf(el), 160);
    if (text) found.add(text);
  }
  return [...found].slice(0, 12);
}

const SENT =
  /thank(s| you)( so much)? for (applying|your (application|interest|submission))|application (has been |was )?(successfully )?(submitted|received|sent)|successfully (submitted|applied)|(we('ve| have)|we) received your application/i;

function sent(): boolean {
  return SENT.test(document.body?.innerText ?? "") || /\/(confirmation|thanks|thank-you|success)\b/i.test(location.pathname);
}

/** Whether a human check on the page has been passed. */
function checkPassed(): boolean {
  return Array.from(
    document.querySelectorAll<HTMLInputElement>(
      "[name=g-recaptcha-response],[name=h-captcha-response],[name=cf-turnstile-response]",
    ),
  ).some((el) => el.value);
}

(window as unknown as Record<string, unknown>).__phoenix = {
  scanFrame, fillAll, elements, problems, sent, checkPassed,
};
