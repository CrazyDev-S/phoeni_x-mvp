/**
 * The backend, for a content script.
 *
 * A content script's own fetches run as Upwork's page: its CORS, and mixed
 * content against an http server. So it asks the background, which holds host
 * permissions, to make the call. Each call is a port of its own, not a one-off
 * message: a worker that hears nothing for 30s is evicted mid-fetch, and a
 * regenerated screening answer can take longer. While a call is out, its port
 * pings, and every message resets the worker's idle timer.
 *
 * Only the proposal writer's endpoints, the email finder's lookup, and sending
 * an email (the mailboxes, a posting's found addresses, send) pass, so a
 * content script reaches no more of the account than the card needs.
 */
import { api, ApiError, type Call } from "./api";

const PORT = "phoenix:api";
const PING_MS = 15_000;
const ALLOWED = [
  "/api/v1/freelancing/proposals",
  "/api/v1/freelancing/profiles",
  "/api/v1/generations/",
  "/api/v1/shared/email-finder/find",
  "/api/v1/shared/email/recipients/",
  "/api/v1/shared/email/send",
];
// Whole paths: the mailboxes, never the outbox the background works through.
const EXACT = ["/api/v1/shared/email"];

type Ask = { path: string; method?: string; body?: string } | { ping: true };
type Reply =
  | { ok: true; data: unknown }
  | { ok: false; status: number; code: string; message: string };

/** Background: answer content scripts' calls. */
export function installApiRelay(): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT || !port.sender?.tab) return;
    port.onMessage.addListener((ask: Ask) => {
      if ("ping" in ask) return; // arriving was the point
      void answer(ask).then((reply) => {
        try {
          port.postMessage(reply);
        } catch {
          // The tab went away first.
        }
      });
    });
  });
}

async function answer({
  path,
  method,
  body,
}: Extract<Ask, { path: string }>): Promise<Reply> {
  const allowed =
    ALLOWED.some((prefix) => path.startsWith(prefix)) ||
    EXACT.includes(path.split("?")[0]!);
  if (!allowed) {
    return {
      ok: false,
      status: 403,
      code: "RELAY",
      message: "Not available from this page.",
    };
  }
  try {
    return { ok: true, data: await api(path, { method, body }) };
  } catch (e) {
    const error = e instanceof ApiError ? e : null;
    return {
      ok: false,
      status: error?.status ?? 0,
      code: error?.code ?? "NETWORK",
      message: e instanceof Error ? e.message : "Could not reach PhoeniX.",
    };
  }
}

/** Content script: `api`, through the background. */
export const relay: Call = <T>(path: string, init: RequestInit = {}) =>
  new Promise<T>((resolve, reject) => {
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: PORT });
    } catch {
      return reject(
        new ApiError(0, "RELOAD", "PhoeniX was updated. Reload this page."),
      );
    }
    const ping = setInterval(
      () => port.postMessage({ ping: true } satisfies Ask),
      PING_MS,
    );
    port.onMessage.addListener((reply: Reply) => {
      clearInterval(ping);
      port.disconnect();
      if (reply.ok) resolve(reply.data as T);
      else reject(new ApiError(reply.status, reply.code, reply.message));
    });
    port.onDisconnect.addListener(() => {
      clearInterval(ping);
      reject(
        new ApiError(0, "DISCONNECTED", "Lost touch with PhoeniX. Try again."),
      );
    });
    port.postMessage({
      path,
      method: init.method,
      body: typeof init.body === "string" ? init.body : undefined,
    } satisfies Ask);
  });
