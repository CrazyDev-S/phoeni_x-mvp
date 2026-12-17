/**
 * Other sites' pages, open inside the desktop app's window. Each is a real
 * browser laid over a part of the portal's page (`src-tauri/src/pages.rs`), so
 * it shows sites that refuse to be framed. Only for the desktop app.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { ProxyServer } from "@/lib/proxy";

/** Left, top, width and height in the portal's page. */
export type Place = [number, number, number, number];

export interface PageLoad {
  page: string;
  url: string;
  loading: boolean;
}

export interface PageOptions {
  /** A browser of its own by this name, signed in apart from every other page and kept between runs. */
  profile?: string;
  /** Runs in every page it loads, before the page's own scripts. */
  script?: string;
  /** A link asking for a new tab comes to the portal as `onNewTab`, rather than replacing the page. */
  tabs?: boolean;
  /** The proxy it reaches the web through (`lib/proxy.ts`); none goes direct. */
  proxy?: ProxyServer | null;
}

/** What a page's own script said (only Upwork's pages may say anything). */
export interface PageReport<T = unknown> {
  page: string;
  report: T;
}

/** Gives back the name the rest of these know the page by. */
export const openPage = (url: string, place: Place, options: PageOptions = {}) =>
  invoke<string>("page_open", { url, place, ...options });
/** Null hides it. */
export const placePage = (page: string, place: Place | null) => invoke<void>("page_place", { page, place });
export const goTo = (page: string, url: string) => invoke<void>("page_go", { page, url });
export const pageBack = (page: string) => invoke<void>("page_back", { page });
export const pageForward = (page: string) => invoke<void>("page_forward", { page });
export const reloadPage = (page: string) => invoke<void>("page_reload", { page });
/** Run a script in the page. It answers, if it may, through `onPageReport`. */
export const runIn = (page: string, script: string) => invoke<void>("page_eval", { page, script });
export const closePage = (page: string) => invoke<void>("page_close", { page });

function hear<T>(event: string, heard: (payload: T) => void): () => void {
  const listening = listen<T>(event, (e) => heard(e.payload));
  return () => void listening.then((stop) => stop());
}

/** Hear of every page that starts or finishes loading. Returns the way to stop. */
export const onPageLoad = (heard: (load: PageLoad) => void) => hear("page-load", heard);
export const onPageReport = <T>(heard: (report: PageReport<T>) => void) => hear("page-report", heard);
/** A link in a page with `tabs` asked for a new tab. */
export const onNewTab = (heard: (asked: { page: string; url: string }) => void) => hear("page-new-tab", heard);

export function boxOf(room: HTMLElement): Place {
  const { left, top, width, height } = room.getBoundingClientRect();
  return [left, top, width, height];
}

/** Edges in the portal's page, as `getBoundingClientRect` gives them. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Menus, lists and dialogs, found whole however small: the points below can miss a small one. */
const FLOATING = "[data-radix-popper-content-wrapper], [role='menu'], [role='listbox'], [role='dialog'], [role='alertdialog']";
/** Where to look for anything else in front: a few points across the room, as fractions of it. */
const LOOK = [0.02, 0.35, 0.65, 0.98];
/** Space kept between the page and whatever is in front of it. */
const GAP = 8;
/** Smaller than this, a page shows nothing worth seeing. */
const LEAST = 80;

/**
 * Where the page belongs now, or null when there is no room for it. A real
 * browser lies over everything the portal draws, so it is cut off under the
 * top bar, and steps aside for a menu, dialog or notice in front of its room:
 * it keeps the largest part of the room left clear, rather than going away, so
 * what it shows stays in sight while the user works beside it.
 */
export function placeIn(room: HTMLElement): Place | null {
  const box = room.getBoundingClientRect();
  const bar = document.querySelector("[data-top-bar]")?.getBoundingClientRect().bottom ?? 0;
  const seen: Box = {
    left: Math.max(box.left, 0),
    top: Math.max(box.top, bar),
    right: Math.min(box.right, window.innerWidth),
    bottom: Math.min(box.bottom, window.innerHeight),
  };
  if (!roomy(seen)) return null;

  // Not one the page is in, as a page inside a dialog is, nor one inside it.
  const layers = new Set(
    [...document.querySelectorAll(FLOATING)].filter((el) => !el.contains(room) && !room.contains(el)),
  );
  for (const x of LOOK) {
    for (const y of LOOK) {
      const layer = inFront(room, seen.left + (seen.right - seen.left) * x, seen.top + (seen.bottom - seen.top) * y);
      if (layer) layers.add(layer);
    }
  }
  const blocks = [...layers].map((layer) => layer.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
  const clear = largestClear(seen, blocks.map(grown));
  return clear && roomy(clear) ? [clear.left, clear.top, clear.right - clear.left, clear.bottom - clear.top] : null;
}

/** What is drawn over the room at this point, whole; null where the room shows. */
function inFront(room: HTMLElement, x: number, y: number): Element | null {
  if (room.contains(document.elementFromPoint(x, y))) return null;
  // While a menu or dialog is open the portal takes no pointer, so nothing of it
  // is hit, not even the room: only what floats is.
  for (const hit of document.elementsFromPoint(x, y)) {
    if (room.contains(hit)) return null;
    if (hit === document.documentElement || hit === document.body || backdrop(hit)) continue;
    return layerOf(hit, room);
  }
  return null;
}

/** A dialog's dimmed backdrop, over the whole window: not in front of the page, only behind the dialog. */
function backdrop(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  return r.left <= 0 && r.top <= 0 && r.right >= clientWidth && r.bottom >= clientHeight;
}

/** The fixed layer `hit` is part of, such as a notice, or else the largest thing around it that is not around the room. */
function layerOf(hit: Element, room: Element): Element {
  let layer = hit;
  for (let at: Element | null = hit; at && !at.contains(room); at = at.parentElement) {
    layer = at;
    if (getComputedStyle(at).position === "fixed") break;
  }
  return layer;
}

/** The largest box inside `room` that none of `blocks` overlaps, or null if none is left. */
function largestClear(room: Box, blocks: Box[]): Box | null {
  const inside = blocks.filter((b) => overlaps(b, room));
  if (!inside.length) return room;
  // The largest clear box has each of its sides on the room's edge or a block's.
  const xs = edges(room.left, room.right, inside.flatMap((b) => [b.left, b.right]));
  const ys = edges(room.top, room.bottom, inside.flatMap((b) => [b.top, b.bottom]));
  let best: Box | null = null;
  let most = 0;
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      for (let k = 0; k < ys.length; k++) {
        for (let l = k + 1; l < ys.length; l++) {
          const box = { left: xs[i], right: xs[j], top: ys[k], bottom: ys[l] };
          const area = (box.right - box.left) * (box.bottom - box.top);
          if (area > most && !inside.some((b) => overlaps(b, box))) {
            best = box;
            most = area;
          }
        }
      }
    }
  }
  return best;
}

const roomy = (b: Box) => b.right - b.left >= LEAST && b.bottom - b.top >= LEAST;
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const grown = (b: Box): Box => ({ left: b.left - GAP, top: b.top - GAP, right: b.right + GAP, bottom: b.bottom + GAP });
const edges = (from: number, to: number, cuts: number[]) =>
  [...new Set([from, to, ...cuts.filter((c) => c > from && c < to)])].sort((a, b) => a - b);
