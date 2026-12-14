/**
 * The portal's line to the extension, in a browser. Registered at runtime for
 * the portal URL in Settings only (`lib/portal-bridge.ts`), so no other site can
 * reach it, and the page needs no extension id: the two talk in window messages,
 * and this passes the ones in `lib/portal-protocol` to the background.
 */
import { isPortalRequest, reply } from "@/lib/portal-protocol";

declare global {
  interface Window {
    __phoenixBridge?: boolean;
  }
}

export default defineContentScript({
  // Placeholder: the real match is the portal URL, registered at runtime.
  matches: ["http://127.0.0.1/*", "http://localhost/*"],
  registration: "runtime",
  main() {
    // Registered on load and also injected into portal tabs already open.
    if (window.__phoenixBridge) return;
    window.__phoenixBridge = true;

    window.addEventListener("message", (event: MessageEvent) => {
      const request: unknown = event.data;
      if (event.source !== window || !isPortalRequest(request)) return;
      // A copy left behind by an extension reload has no one to talk to; the new copy answers.
      if (!chrome.runtime?.id) return;
      const post = (phase: "started" | "done", result?: unknown) =>
        window.postMessage(reply(request, phase, result), location.origin);
      post("started");
      chrome.runtime
        .sendMessage({ type: "portal:ask", request })
        .then((result: unknown) => post("done", result ?? null))
        .catch(() => post("done", null));
    });
  },
});
