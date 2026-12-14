/**
 * Other sites' pages, open inside the desktop app's window. Each is a real
 * browser laid over a part of the portal's page (`src-tauri/src/pages.rs`), so
 * it shows sites that refuse to be framed. Only for the desktop app.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Left, top, width and height in the portal's page. */
export type Place = [number, number, number, number];

export interface PageLoad {
  page: string;
  url: string;
  loading: boolean;
}

/** Gives back the name the rest of these know the page by. */
export const openPage = (url: string, place: Place) => invoke<string>("page_open", { url, place });
/** Null hides it. */
export const placePage = (page: string, place: Place | null) => invoke<void>("page_place", { page, place });
export const pageBack = (page: string) => invoke<void>("page_back", { page });
export const reloadPage = (page: string) => invoke<void>("page_reload", { page });
export const closePage = (page: string) => invoke<void>("page_close", { page });

/** Hear of every page that starts or finishes loading. Returns the way to stop. */
export function onPageLoad(heard: (load: PageLoad) => void): () => void {
  const listening = listen<PageLoad>("page-load", (event) => heard(event.payload));
  return () => void listening.then((stop) => stop());
}

export function boxOf(room: HTMLElement): Place {
  const { left, top, width, height } = room.getBoundingClientRect();
  return [left, top, width, height];
}

/**
 * Where the page belongs now, or null when it should not be seen. A real
 * browser lies over everything the portal draws, so it is cut off under the top
 * bar, and gives way while a dialog, menu or notice is in front of its room.
 */
export function placeIn(room: HTMLElement): Place | null {
  const box = room.getBoundingClientRect();
  const bar = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  const left = Math.max(box.left, 0);
  const right = Math.min(box.right, window.innerWidth);
  const top = Math.max(box.top, bar);
  const bottom = Math.min(box.bottom, window.innerHeight);
  if (right - left < 60 || bottom - top < 60) return null;

  const clear = [0.02, 0.5, 0.98].every((x) =>
    [0.02, 0.5, 0.98].every((y) =>
      room.contains(document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y)),
    ),
  );
  return clear ? [left, top, right - left, bottom - top] : null;
}
