/**
 * Reading Upwork postings off the page, for the shared job list.
 *
 * This knows as little about Upwork as it can: where a posting is on the page
 * (a block holding links to exactly one job, or the job's own page), its key,
 * title, description and skill tokens. Everything else goes up as the page
 * shows it - the block's visible text, and every element Upwork names with
 * data-test / data-qa - and the backend reads Upwork's wording
 * (backend/app/freelancing/capture.py). When Upwork changes its pages, the fix
 * lands on the server, not in a new extension build.
 *
 * Nothing here makes a request to Upwork: it reads what the user already has
 * open, and nothing at all outside the job-browsing pages.
 */

export interface CapturedJob {
  upwork_id: string;
  view: "tile" | "detail";
  url: string;
  title: string | null;
  description: string | null;
  skills: string[];
  labels: Record<string, string>;
  text: string;
}

// A posting is its id: the 21 digits after "~" in every address Upwork gives it,
// "~022124710128118594570". The slug, the query and the page around it are not.
const ID = /~(\d{21})(?!\d)/;

// Where postings are listed or shown. Proposals, messages, contracts and the
// account pages are never read: what is on them is the user's own business.
const JOB_PAGES = /^\/(nx\/search\/jobs|nx\/find-work|nx\/jobs|jobs\/|freelance-jobs\/|ab\/jobs\/)/;
// A link to a posting: /jobs/Title_~id, a slide-over's .../details/~id, /freelance-jobs/...~id.
const JOB_PATH = /\/(jobs|details|freelance-jobs|job)\/.*~\d{21}/;
// A posting open in the tab: its own page, or the slide-over a search or feed
// opens (.../details/~id). Either way it is that posting and nothing else.
const OPEN_PAGE = /^\/(jobs|freelance-jobs|ab\/jobs)\/.*~\d{21}|\/details\/~\d{21}/;
// Upwork's proposal form for a posting. Never read - it is the user's own draft.
const APPLY_PAGE = /^\/nx\/proposals\/job\/~\d{21}/;

const DESCRIPTION = [
  '[data-test="Description"]',
  '[data-test="job-description"]',
  '[data-test*="JobDescription"]',
  '[data-test="job-description-text"]',
  ".job-description",
].join(",");
const SKILL_TOKENS = [
  '[data-test="token"]',
  '[data-test="Skill"]',
  '[data-test="attr-item"]',
  '[data-test*="TokenClamp"] button',
  ".air3-token",
].join(",");
const LABELLED = "[data-test], [data-qa], [data-cy], [data-testid]";
const DETAIL_ROOTS = [
  '[data-test="job-details-viewer"]',
  '[data-test="JobDetails"]',
  ".job-details-content",
  ".air3-slider-content",
  '[role="dialog"]',
].join(",");
const NOT_A_TITLE = /^(about the client|similar jobs|activity on this job|skills and expertise|summary|job details)$/i;

/** The posting id in a URL or path - "022124710128118594570" - or null. */
export function jobKey(text: string | null | undefined): string | null {
  return text?.match(ID)?.[1] ?? null;
}

/** A posting's own page, from its id alone. */
export function jobUrl(key: string): string {
  return `https://www.upwork.com/jobs/~${key}`;
}

/** Upwork's proposal form for a posting, from its id alone. */
export function applyUrl(key: string): string {
  return `https://www.upwork.com/nx/proposals/job/~${key}/apply/`;
}

export function readsJobs(location: Location): boolean {
  return location.hostname.endsWith("upwork.com") && JOB_PAGES.test(location.pathname);
}

function pathOf(url: string | undefined): string | null {
  try {
    const parsed = new URL(url ?? "");
    return parsed.hostname === "www.upwork.com" ? parsed.pathname : null;
  } catch {
    return null;
  }
}

/**
 * The posting open in a tab - its own page or a search's slide-over, alike -
 * or null. This is what is captured alone and what the client watch follows.
 */
export function openPosting(url: string | undefined): string | null {
  const path = pathOf(url);
  return path && OPEN_PAGE.test(path) ? jobKey(path) : null;
}

/**
 * The one posting a tab is about - an open posting, or its proposal form - or
 * null for a list. The panel focuses on that posting alone.
 */
export function postingIn(url: string | undefined): string | null {
  const path = pathOf(url);
  return path && APPLY_PAGE.test(path) ? jobKey(path) : openPosting(url);
}

/** Upwork's proposal form, where a letter is pasted rather than a posting read. */
export function isApplyPage(url: string | undefined): boolean {
  try {
    return APPLY_PAGE.test(new URL(url ?? "").pathname);
  } catch {
    return false;
  }
}

/** Visible text, line by line, as the page renders it. */
function visibleText(el: Element, cap = 60_000): string {
  const raw = (el as HTMLElement).innerText ?? el.textContent ?? "";
  return raw
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, cap);
}

const BLOCK = /^(P|DIV|LI|UL|OL|H[1-6]|SECTION|ARTICLE|BLOCKQUOTE|PRE|TR|BUTTON)$/;

/**
 * The text as the client wrote it, line breaks and blank lines kept. A search
 * tile styles its description to collapse newlines, so the rendered text
 * (innerText) runs every paragraph together; the DOM itself still holds them.
 */
function writtenText(el: Element, cap: number): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node as Text).data;
      return;
    }
    if (!(node instanceof Element) || /^(SCRIPT|STYLE|TEMPLATE)$/.test(node.tagName)) return;
    if (node.tagName === "BR") {
      out += "\n";
      return;
    }
    const block = BLOCK.test(node.tagName);
    if (block) out += "\n";
    node.childNodes.forEach(walk);
    if (block) out += "\n";
  };
  walk(el);
  return out
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, cap);
}

function shortText(el: Element): string {
  return visibleText(el, 2000);
}

/**
 * The posting a link goes to, read from its path alone: a query can carry
 * another page's address, as a freelancer profile's referrer does.
 */
function postingKey(link: HTMLAnchorElement): string | null {
  let path: string;
  try {
    path = new URL(link.href).pathname;
  } catch {
    return null;
  }
  return JOB_PATH.test(path) ? jobKey(path) : null;
}

function keysUnder(el: Element): Set<string> {
  const keys = new Set<string>();
  for (const a of el.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const key = postingKey(a);
    if (key) keys.add(key);
  }
  return keys;
}

/**
 * The block a job link belongs to: the largest ancestor that still holds
 * links to that one job only. It finds tiles in a search list, a feed, or the
 * "similar jobs" rail alike, without knowing how any of them is built.
 */
function tileOf(link: Element, key: string, stop: Element): Element {
  let node: Element = link;
  while (node.parentElement && node.parentElement !== stop && node !== stop) {
    const parent = node.parentElement;
    const keys = keysUnder(parent);
    if (keys.size > 1 || (keys.size === 1 && !keys.has(key))) break;
    // A lone result can climb to the page itself; a tile is never that long.
    // textContent, not innerText: measuring must not force a layout per level.
    if ((parent.textContent ?? "").length > 15_000) break;
    node = parent;
  }
  return node;
}

function labels(root: Element, skip: Element | null): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const el of root.querySelectorAll(LABELLED)) {
    if (count >= 150) break;
    if (skip && (el === skip || skip.contains(el))) continue;
    const name =
      el.getAttribute("data-test") ?? el.getAttribute("data-qa") ?? el.getAttribute("data-cy") ?? el.getAttribute("data-testid");
    if (!name) continue;
    const value = shortText(el);
    if (!value) continue;
    if (out[name]) {
      if (!out[name].includes(value)) out[name] = `${out[name]} | ${value}`.slice(0, 2000);
    } else {
      out[name] = value;
      count += 1;
    }
  }
  return out;
}

function skills(root: Element): string[] {
  const out: string[] = [];
  const add = (text: string) => {
    const skill = text.replace(/\s+/g, " ").trim();
    if (skill && skill.length <= 60 && !/^\+?\d+( more)?$/i.test(skill) && !out.includes(skill)) out.push(skill);
  };
  root.querySelectorAll(SKILL_TOKENS).forEach((el) => add(el.textContent ?? ""));
  if (out.length) return out.slice(0, 60);
  // The posting's own page lists skills under a heading rather than as tokens.
  for (const heading of root.querySelectorAll("h2, h3, h4, h5, strong")) {
    if (!/skills and expertise|mandatory skills|nice-to-have skills/i.test(heading.textContent ?? "")) continue;
    const section = heading.closest("section") ?? heading.parentElement;
    section?.querySelectorAll("a, span, li").forEach((el) => {
      if (!el.children.length && el !== heading && !/skills/i.test(el.textContent ?? "")) add(el.textContent ?? "");
    });
  }
  return out.slice(0, 60);
}

function title(root: Element, fallback?: string | null): string | null {
  for (const heading of root.querySelectorAll("h1, h2, h3, h4, [data-test='job-title']")) {
    const text = (heading.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length >= 4 && text.length <= 300 && !NOT_A_TITLE.test(text)) return text;
  }
  return fallback?.trim() || null;
}

function capture(root: Element, key: string, view: CapturedJob["view"], url: string, titleText: string | null): CapturedJob {
  const description = root.querySelector(DESCRIPTION);
  return {
    upwork_id: key,
    view,
    url,
    title: titleText,
    description: description ? writtenText(description, 30_000) : null,
    skills: skills(root),
    labels: labels(root, description),
    text: visibleText(root),
  };
}

/** The posting open on this page (its own page, or a search's slide-over), if any. */
function detail(doc: Document, location: Location): CapturedJob | null {
  const key = openPosting(location.href);
  if (!key) return null;
  const candidates = Array.from(doc.querySelectorAll(DETAIL_ROOTS)).filter((el) => visibleText(el, 400).length > 200);
  const root = candidates[0] ?? doc.querySelector("main") ?? doc.body;
  const pageTitle = doc.title.split(/\s+[-|–]\s+/)[0];
  return capture(root, key, "detail", jobUrl(key), title(root, pageTitle));
}

/**
 * What this page sends to the shared list. A posting open - its own page or a
 * search's slide-over - is the posting the user opened, so it goes alone: not
 * the list behind it, its "similar jobs" rail, or the client's other jobs.
 * Otherwise every posting the list shows, one tile each.
 */
export function harvest(doc: Document, location: Location): CapturedJob[] {
  if (!readsJobs(location)) return [];
  const open = detail(doc, location);
  if (open) return [open];

  const out: CapturedJob[] = [];
  const seen = new Set<string>();
  for (const link of doc.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const key = postingKey(link);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const tile = tileOf(link, key, doc.body);
    out.push(capture(tile, key, "tile", jobUrl(key), (link.textContent ?? "").replace(/\s+/g, " ").trim() || title(tile)));
  }
  return out;
}

/** A cheap fingerprint, so an unchanged posting is not sent again. */
export function fingerprint(job: CapturedJob): string {
  const text = `${job.title}|${job.description}|${job.skills.join(",")}|${job.text}`;
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return `${job.view}:${hash}`;
}
