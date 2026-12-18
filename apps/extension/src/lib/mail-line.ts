/**
 * This browser's live line to the server (`/email/live`). The moment a test or
 * an email waits for a browser, the server says "look" and this one syncs at
 * once (`sync` in lib/mail). The browser that has the mailbox ready takes the
 * work and sends it within seconds, whichever browser or device the portal was
 * used in. "Check now" in the portal comes the same way.
 *
 * Every 20 seconds the line says this browser is still here, which keeps the
 * worker awake as Chrome intends (a WebSocket in use extends a worker's life
 * from 116 on). If it drops (the server restarted, the network blinked), it
 * opens again a few seconds later or at the worker's next alarm, and looks
 * once open, in case a word was missed meanwhile.
 */
import { getSettings } from "./api";
import { API_BASE_KEY, TOKEN_KEY } from "./constants";
import { sync, thisBrowser } from "./mail";

const PATH = "/api/v1/shared/email/live";
// A worker is put to sleep after 30 idle seconds.
const AWAKE_MS = 20_000;
const AGAIN_MS = 3_000;
// The server refused the token: no use trying again until it changes.
const REFUSED = 4401;

let socket: WebSocket | null = null;
let opening = false;
let refused = false;

export function installMailLine(): void {
  void connect();
  chrome.alarms.onAlarm.addListener(() => void connect());
  // Signed in again, or pointed at another server: the line opens with the new settings.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(TOKEN_KEY in changes || API_BASE_KEY in changes))
      return;
    refused = false;
    if (socket) socket.close();
    else void connect();
  });
}

async function connect(): Promise<void> {
  if (socket || opening || refused) return;
  opening = true;
  try {
    const { apiBase, token } = await getSettings();
    if (!token) return;
    const hello = JSON.stringify({ token, browser: await thisBrowser() });
    const ws = new WebSocket(`${apiBase.replace(/^http/, "ws")}${PATH}`);
    socket = ws;
    let awake: ReturnType<typeof setInterval> | undefined;

    ws.onopen = () => {
      ws.send(hello);
      awake = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send("awake");
      }, AWAKE_MS);
      void sync();
    };
    ws.onmessage = (event) => {
      const said = JSON.parse(String(event.data)) as { type?: string } | null;
      if (said?.type === "look") void sync();
    };
    // Also how a failed attempt ends.
    ws.onclose = (event) => {
      clearInterval(awake);
      if (socket === ws) socket = null;
      if (event.code === REFUSED) refused = true;
      else setTimeout(() => void connect(), AGAIN_MS);
    };
  } finally {
    opening = false;
  }
}
