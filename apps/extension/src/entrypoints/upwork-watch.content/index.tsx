/**
 * Client watch. While a posting is open on Upwork - its own page or the
 * slide-over a search opens - this keeps PhoeniX watching its client and shows
 * a small card with what they are doing.
 *
 * The loop is the whole job: read the open page once, then every ~2 minutes
 * either refresh (alerts on: a hidden reload of the posting, so a client visit
 * or a new interview is seen as it happens) or just say "still here" (alerts
 * off: a teammate relays it, so this browser asks Upwork for nothing). The
 * background does the reading and the talking; see `lib/upwork-watch.ts`.
 *
 * The card also finds who the client is (from everything this page holds) and
 * the posting's related portfolio. Both searches run on the server, and while
 * one does the card beats every few seconds (alongside the loop, never
 * instead of it) to show the answer the moment it lands.
 */
import { useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";

import { harvestPage, openPosting } from "@phoenix/upwork-page";

import type {
  ReadMode,
  TabMessage,
  WatchMessage,
  WatchReply,
  WatchState,
} from "@/lib/upwork-watch";

import { Card, type View } from "./Card";
import css from "./card.css?raw";

const REFRESH_MS = 110_000;
// Jitter, so a watch is never a perfectly regular beat.
const REFRESH_JITTER_MS = 20_000;
const HEARTBEAT_MS = 120_000;
const RETRY_MS = 15_000;
const SIGNED_OUT_RETRY_MS = 60_000;
const SEARCH_POLL_MS = 4_000;

export default defineContentScript({
  matches: ["https://www.upwork.com/*"],
  runAt: "document_idle",
  // Styles go into the card's shadow root as text: no web-accessible resources.
  cssInjectionMode: "manual",

  async main(ctx) {
    let view: View | null = null;
    // Times the portal opened this page to find its client: the card opens that row each time.
    let asks = 0;
    const subscribers = new Set<() => void>();
    const show = (next: View | null) => {
      view = next?.kind === "watching" ? { ...next, ask: asks } : next;
      subscribers.forEach((notify) => notify());
    };
    const subscribe = (notify: () => void) => {
      subscribers.add(notify);
      return () => subscribers.delete(notify);
    };

    let key: string | null = null;
    let state: WatchState | null = null;
    let timer: number | undefined;
    let searchTimer: number | undefined;

    async function send(message: WatchMessage): Promise<WatchReply> {
      try {
        return await chrome.runtime.sendMessage(message);
      } catch {
        return {
          ok: false,
          signedOut: false,
          error: "PhoeniX was updated. Reload this page to keep watching.",
        };
      }
    }

    function apply(reply: WatchReply) {
      if (reply.ok) {
        state = reply.state;
        show({ kind: "watching", state });
      } else if (reply.notIt) {
        // Kept out of the shared list: nothing to watch, so the card only says why.
        state = null;
        show({ kind: "not_it", category: reply.notIt.category });
      } else {
        show(
          state
            ? { kind: "watching", state, problem: reply.error }
            : { kind: "error", ...reply },
        );
      }
      followSearch();
    }

    /** While a search on the posting runs (portfolio or client), a heartbeat every few seconds. */
    function followSearch() {
      clearTimeout(searchTimer);
      const running = [state?.portfolio_search, state?.client_search].some(
        (s) => s?.running,
      );
      if (!running) return;
      searchTimer = ctx.setTimeout(async () => {
        const mine = key;
        if (!mine) return;
        const reply = await send({
          type: "watch:report",
          key: mine,
          url: location.href,
          read: "none",
        });
        if (key === mine) apply(reply);
      }, SEARCH_POLL_MS);
    }

    async function findPortfolio() {
      const mine = key;
      if (!mine || !state) return;
      const reply = await send({
        type: "watch:portfolio",
        key: mine,
        url: location.href,
        jobId: state.job_id,
      });
      if (key === mine) apply(reply);
    }

    async function findClient() {
      const mine = key;
      if (!mine || !state) return;
      const page = harvestPage(document, mine);
      // Running from the click on, as the server will say once it has started.
      show({
        kind: "watching",
        state: {
          ...state,
          client_search: {
            started_at: new Date().toISOString(),
            by: null,
            running: true,
            error: null,
          },
        },
      });
      const reply = await send({
        type: "watch:client",
        key: mine,
        url: location.href,
        jobId: state.job_id,
        page,
      });
      if (key === mine) apply(reply);
    }

    function plan(reply: WatchReply) {
      clearTimeout(timer);
      if (!reply.ok && reply.notIt) return; // the verdict stands; reading again changes nothing
      const [read, wait]: [ReadMode, number] = !state
        ? [
            "page",
            !reply.ok && reply.signedOut ? SIGNED_OUT_RETRY_MS : RETRY_MS,
          ]
        : state.notify
          ? ["fresh", REFRESH_MS + Math.random() * REFRESH_JITTER_MS]
          : ["none", HEARTBEAT_MS];
      timer = ctx.setTimeout(() => void look(read), wait);
    }

    async function look(read: ReadMode) {
      const mine = key;
      if (!mine) return;
      clearTimeout(timer);
      if (read === "fresh" && state)
        show({ kind: "watching", state, refreshing: true });
      const reply = await send({
        type: "watch:report",
        key: mine,
        url: location.href,
        read,
      });
      if (key !== mine) return; // the tab moved on while this was out
      apply(reply);
      plan(reply);
      if (reply.ok && reply.find === "client") {
        asks += 1;
        void findClient();
      }
    }

    async function setNotify(notify: boolean) {
      const mine = key;
      if (!mine || !state) return;
      const reply = await send({
        type: "watch:notify",
        key: mine,
        jobId: state.job_id,
        notify,
      });
      if (key !== mine) return;
      apply(reply);
      // Turned on: see the client now rather than in two minutes.
      if (reply.ok && notify) void look("fresh");
      else plan(reply);
    }

    function follow() {
      const next = openPosting(location.href);
      if (next === key) return;
      clearTimeout(timer);
      clearTimeout(searchTimer);
      key = next;
      state = null;
      show(key ? { kind: "loading" } : null);
      if (key) void look("page");
    }

    function App() {
      const current = useSyncExternalStore(subscribe, () => view);
      return current ? (
        <Card
          view={current}
          onNotify={setNotify}
          onFindPortfolio={findPortfolio}
          onFindClient={findClient}
        />
      ) : null;
    }

    const ui = await createShadowRootUi<Root>(ctx, {
      name: "phoenix-client-watch",
      position: "inline",
      anchor: "body",
      append: "last",
      css,
      isolateEvents: true,
      onMount(container) {
        const root = createRoot(container);
        root.render(<App />);
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });
    ui.mount();

    // Another tab of this browser changed the alerts for the same posting.
    chrome.runtime.onMessage.addListener((message: TabMessage) => {
      if (message?.type === "watch:state" && message.key === key) {
        const reply: WatchReply = { ok: true, state: message.state };
        apply(reply);
        plan(reply);
      }
      return false;
    });
    // Upwork navigates in-app: a slide-over opening or closing is a URL change.
    ctx.addEventListener(window, "wxt:locationchange", follow);
    follow();
  },
});
