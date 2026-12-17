/**
 * Web pages the desktop app shows inside itself, never in another browser.
 * Every link the portal opens in a new window or tab comes here
 * (`src-tauri/src/main.rs`), and `InAppLinks` sends it on: the portal's own
 * pages to their route, Upwork's to the Upwork browser, any other site to the
 * page view in place of the portal's page (`InAppBrowser`).
 */
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

let shown: string | null = null;
const listeners = new Set<() => void>();

function show(url: string | null): void {
  shown = url;
  listeners.forEach((notify) => notify());
}

/** Show this site's page in the app, in place of the portal's page until closed. */
export const openInApp = (url: string) => show(url);
export const closeInApp = () => show(null);

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}

/** The address shown in the app now, or null. */
export function useInAppPage(): string | null {
  return useSyncExternalStore(subscribe, () => shown, () => null);
}

/** Hear of every link the portal asked to open in a new window. Returns the way to stop. */
export function onOpenInApp(heard: (url: string) => void): () => void {
  const listening = listen<string>("open-in-app", (event) => heard(event.payload));
  return () => void listening.then((stop) => stop());
}
