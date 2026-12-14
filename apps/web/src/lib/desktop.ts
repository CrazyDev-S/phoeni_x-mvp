"use client";

/**
 * The few things the desktop app does differently from a browser tab. Asked at
 * run time: the pages are the same files in both.
 */
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

export function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Save to the Downloads folder, under a free name. Gives back the saved file's path. */
export async function saveToDownloads(blob: Blob, name: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // Headers are ASCII; resume names are not always.
  return invoke<string>("save_download", bytes, { headers: { "x-file-name": encodeURIComponent(name) } });
}

/** Show a saved file in Explorer, Finder or the file manager. */
export function revealFile(path: string): Promise<void> {
  return invoke("reveal_file", { path });
}

/** The installed app's own version. */
export const appVersion = getVersion;

/** Download a newer version, when the server has one. Gives back the version ready to install. */
export function fetchUpdate(server: string): Promise<string | null> {
  return invoke("fetch_update", { server });
}

/** Install it. The app closes and opens as the new version, so this only comes back to say it failed. */
export function installUpdate(): Promise<void> {
  return invoke("install_update");
}

const never = () => () => undefined;

/** `isDesktop`, for rendering: false while the prerendered page is taking over. */
export function useDesktop(): boolean {
  return useSyncExternalStore(never, isDesktop, () => false);
}
