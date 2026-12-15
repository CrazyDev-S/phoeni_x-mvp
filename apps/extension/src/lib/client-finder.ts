/**
 * Who a posting's client is, and their LinkedIn. The lookup runs on the
 * server's worker (the backend's `freelancing.client_finder`) and its answer
 * lives on the shared posting, coming back with the client watch. This half
 * reads the page: everything it holds, hidden parts included, for the server
 * to search the web with.
 */
import type { Teammate } from "./portfolio";

export interface ClientLinkedIn {
  url: string;
  kind: "person" | "company";
  name: string;
  /** "Posted this job", their title at the company ("CTO"), or "Company page". */
  role: string;
  why: string;
  /** A search result or the page showed the address; false is the model's unconfirmed lead. */
  seen: boolean;
}

export interface ClientIdentity {
  person: string;
  company: string;
  summary: string;
  confidence: "high" | "medium" | "low" | "none";
  clues: string[];
  linkedin: ClientLinkedIn[];
  found_at: string;
  found_by: Teammate | null;
}

export interface PageHarvest {
  url: string;
  title: string;
  text: string;
  links: { url: string; text: string }[];
}

const TEXT_MAX = 110_000;
const LINKS_MAX = 600;
const LABEL_MAX = 300;
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "IFRAME"]);
const BLOCK =
  /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|BUTTON|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TD|TH|TR|UL)$/;
// Words an element carries outside its text: tooltips, icon labels, image descriptions.
const WORDS = ["alt", "title", "aria-label", "data-tooltip", "data-original-title"];
const LINKS = "a[href], area[href], [data-href], [data-url], [data-link]";

/**
 * Everything the open posting's page holds: its text with the hidden parts
 * (clamped descriptions, collapsed sections, tooltips, alt text) and every
 * link that leaves the site, hidden ones included. On a search's slide-over
 * only the slide-over, never the list of other clients' postings behind it.
 */
export function harvestPage(doc: Document, key: string): PageHarvest {
  const root = postingArea(doc, key);

  let raw = "";
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && SKIP.has(node.tagName.toUpperCase()) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node && raw.length < TEXT_MAX * 2; node = walker.nextNode()) {
    if (!(node instanceof Element)) {
      raw += node.nodeValue ?? "";
      continue;
    }
    if (BLOCK.test(node.tagName.toUpperCase())) raw += "\n";
    for (const name of WORDS) {
      const value = node.getAttribute(name);
      if (value) raw += `\n${value}\n`;
    }
  }
  const lines = new Set<string>();
  for (const line of raw.split("\n")) {
    const clean = line.replace(/\s+/g, " ").trim();
    if (clean) lines.add(clean);
  }

  const links = new Map<string, string>();
  for (const el of root.querySelectorAll(LINKS)) {
    if (links.size >= LINKS_MAX) break;
    const value = ["href", "data-href", "data-url", "data-link"].map((name) => el.getAttribute(name)).find(Boolean);
    let url: URL;
    try {
      url = new URL(value!, doc.baseURI);
    } catch {
      continue;
    }
    // Upwork's own links say nothing the text does not; the ones that leave it may name the client.
    if (url.host === location.host || url.protocol === "javascript:") continue;
    const label = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!links.has(url.href)) links.set(url.href, label.slice(0, LABEL_MAX));
  }

  return {
    url: location.href,
    title: doc.title.slice(0, 500),
    text: Array.from(lines).join("\n").slice(0, TEXT_MAX),
    links: Array.from(links, ([url, text]) => ({ url, text })),
  };
}

/** A search's slide-over showing this posting, or the whole page on the posting's own. */
function postingArea(doc: Document, key: string): Element {
  const over = Array.from(doc.querySelectorAll(".air3-slider-content, [role='dialog']")).find(
    (el) => el.getClientRects().length > 0 && el.innerHTML.includes(key),
  );
  return over ?? doc.body;
}
