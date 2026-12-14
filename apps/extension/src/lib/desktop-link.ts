/**
 * The line to the PhoeniX desktop app. Its window is not in this browser, so it
 * cannot use the portal's relay; instead it listens on this computer only, and
 * the background connects to it and answers the same requests.
 *
 * The app may not be running, or not yet, so this tries whenever the worker
 * wakes: the team alerts alarm (`lib/upwork-watch`) sees to that every 30
 * seconds. Connected, its messages keep the worker awake, as Chrome intends
 * (a WebSocket in use extends a worker's life from 116 on).
 */
import { answerPortal } from "./portal-answers";
import { isPortalRequest, reply } from "./portal-protocol";

// The same port as `apps/desktop/src-tauri/src/bridge.rs`.
const APP = "ws://127.0.0.1:47615";
// A worker is put to sleep after 30 idle seconds.
const AWAKE_MS = 20_000;

let socket: WebSocket | null = null;

export function installDesktopLink(): void {
  connect();
  chrome.alarms.onAlarm.addListener(connect);
}

function connect(): void {
  if (socket) return;
  const ws = new WebSocket(APP);
  socket = ws;
  let awake: ReturnType<typeof setInterval> | undefined;
  const send = (message: unknown) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };

  ws.onopen = () => {
    awake = setInterval(() => send({ type: "awake" }), AWAKE_MS);
  };
  // Also how a failed attempt ends: the next wake tries again.
  ws.onclose = () => {
    clearInterval(awake);
    socket = null;
  };
  ws.onmessage = (event) => {
    const request: unknown = JSON.parse(String(event.data));
    if (!isPortalRequest(request)) return;
    send(reply(request, "started"));
    void answerPortal(request).then((result) => send(reply(request, "done", result)));
  };
}
