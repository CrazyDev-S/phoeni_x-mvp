/**
 * Which PhoeniX server this client talks to.
 *
 * The website is built for one server. An installed desktop app outlives any
 * one address, so there it is the user's setting, changed on the sign-in page,
 * and the built-in address is only where it starts.
 */
import { isDesktop } from "./desktop";

const KEY = "phoenix.server";
const BUILT_IN = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export function serverAddress(): string {
  if (!isDesktop()) return BUILT_IN;
  return localStorage.getItem(KEY) ?? BUILT_IN;
}

/** The address as typed, tidied: "10.0.0.4:8000/" is "http://10.0.0.4:8000". Null when it is not one. */
export function parseServerAddress(typed: string): string | null {
  const text = typed.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    return url.hostname ? url.origin : null;
  } catch {
    return null;
  }
}

/** Whether a PhoeniX server answers there. */
export async function reachable(address: string): Promise<boolean> {
  try {
    const res = await fetch(`${address}/health`, { signal: AbortSignal.timeout(8_000) });
    return res.ok && ((await res.json()) as { status?: string }).status === "ok";
  } catch {
    return false;
  }
}

/** Point the app at another server. The page reloads, as everything read so far came from the old one. */
export function switchServer(address: string): void {
  localStorage.setItem(KEY, address);
  window.location.reload();
}
