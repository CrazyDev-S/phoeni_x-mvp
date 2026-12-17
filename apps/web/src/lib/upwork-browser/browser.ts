/**
 * The Upwork browser: the desktop app's own browser for Upwork, signed in to one
 * account (its pages share a browser profile of their own, kept between runs),
 * with tabs like an editor's. It does in the app what the PhoeniX extension
 * does in Chrome: every posting a tab lists or shows goes to the shared list,
 * lists refresh themselves every few minutes, and an open posting's client is
 * watched (`capture.ts`, `watch.ts`); its tools sit beside the page.
 *
 * Its tabs sit on the Jobs page, after the job list, which is the first tab
 * and cannot be closed: no tab shown (`activeId` null) is the list. It lives
 * for the whole visit, not one page of the portal: tabs keep their place,
 * their pages and their watches while the person is elsewhere. Each tab's
 * page is a native browser laid over the room the Jobs page leaves for it
 * (`attach`) while that tab is shown; the others wait hidden. A tab's page
 * loads when it is first shown, and a visit starts on the list.
 *
 * A proxy is optional: pages go Direct unless one is chosen in the app's
 * proxy bar (`lib/proxy.ts`, shared with Auto apply), and then through it.
 * Proxied pages keep their own sign-in (`upwork-proxied`), so a session made
 * through the proxy is never used from this computer's own address.
 */
import { openPosting } from "@phoenix/upwork-page";
import { useSyncExternalStore } from "react";

import { activeProxy, onProxySettings } from "@/lib/proxy";
import {
  boxOf,
  closePage,
  goTo,
  onNewTab,
  onPageLoad,
  onPageReport,
  openPage,
  pageBack,
  pageForward,
  placeIn,
  placePage,
  reloadPage,
  runIn,
  type PageLoad,
  type Place,
} from "@/lib/web-page";

import { agentScript, questionScript, refreshScript, type AgentReport, type Question, type Shortcut } from "./agent";
import { NO_CAPTURE, TabCapture, type CaptureView } from "./capture";
import {
  isUpwork,
  kindOf,
  loadTabs,
  newTabId,
  postingOf,
  saveTabs,
  titleOf,
  UPWORK_HOME,
  type SavedTab,
  type TabKind,
} from "./tabs";
import { Watch, type WatchEvent, type WatchState, type WatchView } from "./watch";

/** Where the tabs are: beside the job list. */
export const JOBS_ROUTE = "/freelancing/jobs";

/** A tab as the screen shows it. */
export interface TabView extends SavedTab {
  kind: TabKind;
  /** The posting it is about (its page or its proposal form), or null. */
  posting: string | null;
  loading: boolean;
  /** Its page could not be opened. */
  problem: string | null;
  capture: CaptureView;
  /** When a list tab refreshes next. */
  nextCheck: number | null;
}

export interface BrowserView {
  tabs: TabView[];
  active: TabView | null;
}

// A list left open is refreshed every few minutes, as the extension does in Chrome.
const LIST_CHECK_MS = 5 * 60_000;
const LIST_CHECK_JITTER_MS = 30_000;
// Someone clicked, typed or scrolled in the shown tab this recently: they are using it.
const IN_USE_MS = 60_000;

interface Live {
  page: Promise<string> | null;
  /** Opened through the proxy relay: fixed for the page's life. */
  relayed: boolean;
  label: string | null;
  problem: string | null;
  loading: boolean;
  placed: string;
  moving: boolean;
  capture: TabCapture;
  captureView: CaptureView;
  lastUse: number;
  list: { url: string; at: number; timer: ReturnType<typeof setTimeout> } | null;
}

let script: string | null = null;
const pageScript = () => (script ??= agentScript());

class UpworkBrowser {
  private tabs: SavedTab[] = [];
  private activeId: string | null = null;
  private live = new Map<string, Live>();
  private watches = new Map<string, Watch>();
  private answers = new Map<number, { label: string; done: (value: unknown) => void }>();
  private asked = 0;
  private room: HTMLElement | null = null;
  private frame = 0;
  private view: BrowserView = { tabs: [], active: null };
  private listeners = new Set<() => void>();
  private watchListeners = new Set<() => void>();
  private started = false;
  private restored = false;
  private navigate: () => void = () => undefined;
  private alert: (state: WatchState, event: WatchEvent) => void = () => undefined;

  /** Once, in the desktop app: the tabs as they were left, and an ear for their pages. */
  start(options: { navigate: () => void; alert: (state: WatchState, event: WatchEvent) => void }): void {
    this.navigate = options.navigate;
    this.alert = options.alert;
    if (this.started) return;
    this.started = true;
    this.load();
    onPageLoad((load) => this.loaded(load));
    onPageReport<AgentReport>(({ page, report }) => this.heard(page, report));
    onNewTab(({ url }) => (isUpwork(url) ? this.open(url) : window.open(url, "_blank", "noopener,noreferrer")));
    onProxySettings(() => this.reroute());
    this.changed();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  get = () => this.view;

  subscribeWatches = (listener: () => void) => {
    this.watchListeners.add(listener);
    return () => void this.watchListeners.delete(listener);
  };
  watchView = (key: string | null): WatchView | null => (key ? (this.watches.get(key)?.view ?? null) : null);

  /** The tabs as they were left, once: before the first change to them. The list stays shown. */
  private load(): void {
    if (this.restored) return;
    this.restored = true;
    this.tabs = [...loadTabs(), ...this.tabs];
  }

  /** Show `url` in a tab: the one already on that posting, or a new one beside the shown tab. */
  open(url: string): void {
    this.load();
    const posting = postingOf(url);
    const same =
      posting && this.tabs.find((tab) => postingOf(tab.url) === posting && kindOf(tab.url) === kindOf(url));
    if (same) return this.activate(same.id);
    const tab: SavedTab = { id: newTabId(), url, title: titleOf(url) };
    const at = this.tabs.findIndex((t) => t.id === this.activeId);
    this.tabs.splice(at < 0 ? this.tabs.length : at + 1, 0, tab);
    this.activate(tab.id);
  }

  /** Open `url` in a tab from anywhere in the portal, and bring the Jobs page forward. */
  visit(url: string): void {
    this.open(url);
    this.navigate();
  }

  /** Bring the tab on a posting forward, and the Jobs page with it. */
  show(posting: string): void {
    const tab = this.tabs.find((t) => openPosting(t.url) === posting);
    if (tab) this.activate(tab.id);
    this.navigate();
  }

  /** Show a tab, or the job list for null. */
  activate(id: string | null): void {
    if (id !== null && !this.tabs.some((tab) => tab.id === id)) return;
    const before = this.activeId;
    this.activeId = id;
    if (before && before !== id) this.hide(before);
    this.changed();
  }

  /** The next or previous tab, the job list among them. */
  step(direction: 1 | -1): void {
    const ids = [null, ...this.tabs.map((tab) => tab.id)];
    const at = ids.indexOf(this.activeId);
    this.activate(ids[(at + direction + ids.length) % ids.length]);
  }

  move(id: string, to: number): void {
    const from = this.tabs.findIndex((tab) => tab.id === id);
    if (from < 0) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(Math.max(0, Math.min(to, this.tabs.length)), 0, tab);
    this.changed();
  }

  close(id: string): void {
    const at = this.tabs.findIndex((tab) => tab.id === id);
    if (at < 0) return;
    this.tabs.splice(at, 1);
    const live = this.live.get(id);
    this.live.delete(id);
    if (live) {
      clearTimeout(live.list?.timer);
      void live.page?.then(closePage).catch(() => undefined);
    }
    if (this.activeId === id) this.activeId = (this.tabs[at] ?? this.tabs[at - 1])?.id ?? null;
    this.syncWatches();
    this.changed();
  }

  closeOthers(id: string): void {
    this.tabs.filter((tab) => tab.id !== id).forEach((tab) => this.close(tab.id));
  }

  closeRight(id: string): void {
    const at = this.tabs.findIndex((tab) => tab.id === id);
    this.tabs.slice(at + 1).forEach((tab) => this.close(tab.id));
  }

  /** The address bar: an address, or words to search Upwork's jobs for. */
  go(input: string): void {
    const text = input.trim();
    if (!text) return;
    const url = /^https?:\/\//i.test(text)
      ? text
      : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(text)
        ? `https://${text}`
        : `https://www.upwork.com/nx/search/jobs/?q=${encodeURIComponent(text)}`;
    const id = this.activeId;
    const label = id ? this.live.get(id)?.label : null;
    if (!id) return this.open(url);
    if (label) void goTo(label, url);
    else this.setUrl(id, url);
  }

  back = () => this.withPage(pageBack);
  forward = () => this.withPage(pageForward);
  reload = () => this.withPage(reloadPage);

  /** Try the shown tab's page again after it failed to open. */
  retry(): void {
    const live = this.activeId ? this.live.get(this.activeId) : null;
    if (live && !live.label) {
      live.page = null;
      live.problem = null;
      this.changed();
    }
  }

  /**
   * Keep the shown tab's page over `room` for as long as it is on screen. While
   * no room is (the person is elsewhere in the portal), every page waits hidden.
   */
  attach(room: HTMLElement): () => void {
    this.room = room;
    const follow = () => {
      this.frame = requestAnimationFrame(follow);
      this.place();
    };
    follow();
    return () => {
      cancelAnimationFrame(this.frame);
      if (this.room === room) this.room = null;
      for (const id of this.live.keys()) this.hide(id);
    };
  }

  async setNotify(posting: string, notify: boolean): Promise<void> {
    await this.watches.get(posting)?.setNotify(notify);
  }

  /** Ask the page showing `posting`; null when no tab could answer. */
  ask(posting: string, question: Question): Promise<unknown> {
    const tabs = [...this.tabs].sort((a, b) => Number(b.id === this.activeId) - Number(a.id === this.activeId));
    const label = tabs
      .filter((tab) => openPosting(tab.url) === posting)
      .map((tab) => this.live.get(tab.id)?.label)
      .find(Boolean);
    if (!label) return Promise.resolve(null);
    const id = ++this.asked;
    return new Promise((resolve) => {
      const done = (value: unknown) => {
        clearTimeout(timer);
        this.answers.delete(id);
        resolve(value ?? null);
      };
      const timer = setTimeout(() => done(null), question.what === "store" && question.fresh ? 25_000 : 12_000);
      this.answers.set(id, { label, done });
      runIn(label, questionScript(id, question)).catch(() => done(null));
    });
  }

  // --- the pages -------------------------------------------------------------------------

  private place(): void {
    const room = this.room;
    const id = this.activeId;
    const tab = id ? this.tabs.find((t) => t.id === id) : undefined;
    if (!room || !tab) return;
    const live = this.liveOf(tab.id);
    if (!live.page && !live.problem) return this.openPage(tab, live, boxOf(room));
    if (!live.label || live.moving) return;
    const place = placeIn(room);
    const where = JSON.stringify(place);
    if (where === live.placed) return;
    live.placed = where;
    live.moving = true;
    void placePage(live.label, place).finally(() => (live.moving = false));
  }

  private openPage(tab: SavedTab, live: Live, box: Place): void {
    const proxy = activeProxy();
    const opening = openPage(tab.url, box, { profile: "upwork", script: pageScript(), tabs: true, proxy });
    live.loading = true;
    live.relayed = proxy !== null;
    live.page = opening;
    opening.then(
      (label) => {
        // Closed, or opened again on another route, while it was opening.
        if (this.live.get(tab.id) !== live || live.page !== opening) return void closePage(label);
        live.label = label;
        live.placed = "";
        if (this.activeId !== tab.id || !this.room) this.hide(tab.id);
        this.syncWatches();
        this.changed();
      },
      (error) => {
        if (live.page !== opening) return;
        live.problem = String(error);
        live.loading = false;
        this.changed();
      },
    );
    this.changed();
  }

  /**
   * The proxy changed. From one proxy to another the relay moves every page at
   * once; between Direct and a proxy each page opens again where it was, as a
   * webview's way out is fixed when it opens. Hidden ones open hidden.
   */
  private reroute(): void {
    const relayed = activeProxy() !== null;
    for (const [id, live] of this.live) {
      const tab = this.tabs.find((t) => t.id === id);
      if (!tab || !live.page || live.relayed === relayed) continue;
      const old = live.page;
      live.page = null;
      live.label = null;
      live.problem = null;
      live.placed = "";
      void old.then(closePage).catch(() => undefined);
      const room = this.activeId === id ? this.room : null;
      this.openPage(tab, live, room ? boxOf(room) : [0, 0, 0, 0]);
    }
  }

  private hide(id: string): void {
    const live = this.live.get(id);
    if (!live?.label || live.placed === "null") return;
    live.placed = "null";
    void placePage(live.label, null);
  }

  private withPage(act: (label: string) => Promise<void>): void {
    const label = this.activeId ? this.live.get(this.activeId)?.label : null;
    if (label) void act(label);
  }

  private liveOf(id: string): Live {
    let live = this.live.get(id);
    if (!live) {
      live = {
        page: null,
        relayed: false,
        label: null,
        problem: null,
        loading: false,
        placed: "",
        moving: false,
        capture: new TabCapture(),
        captureView: NO_CAPTURE,
        lastUse: 0,
        list: null,
      };
      this.live.set(id, live);
    }
    return live;
  }

  private tabOf(label: string): string | null {
    for (const [id, live] of this.live) if (live.label === label) return id;
    return null;
  }

  // --- what the pages say ---------------------------------------------------------------

  private loaded(load: PageLoad): void {
    const id = this.tabOf(load.page);
    const live = id ? this.live.get(id) : undefined;
    if (!id || !live) return;
    live.loading = load.loading;
    this.setUrl(id, load.url);
  }

  /** A page's word: Upwork's page wrote it, so it is read with care. */
  private heard(label: string, report: AgentReport): void {
    if (!report || typeof report !== "object") return;
    if (report.kind === "answer") {
      const asked = this.answers.get(report.id);
      // Only the page that was asked may answer.
      if (asked?.label === label) asked.done(report.value);
      return;
    }
    const id = this.tabOf(label);
    const live = id ? this.live.get(id) : undefined;
    if (!id || !live) return;
    if (report.kind === "page" && Array.isArray(report.jobs)) {
      this.setUrl(id, report.url, report.title);
      void live.capture.take(report.jobs, report.refreshed === true).then((view) => {
        live.captureView = view;
        this.changed();
      });
    } else if (report.kind === "use") {
      live.lastUse = Date.now();
    } else if (report.kind === "key") {
      this.shortcut(id, report.key);
    }
  }

  private shortcut(id: string, key: Shortcut): void {
    if (key === "close") this.close(id);
    else if (key === "new") this.open(UPWORK_HOME);
    else this.step(key === "next" ? 1 : -1);
  }

  /** A tab is at a new address (or the same, with its title now known). */
  private setUrl(id: string, url: string, pageTitle?: string): void {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab || typeof url !== "string") return;
    const moved = tab.url !== url;
    tab.url = url;
    tab.title = pageTitle !== undefined || moved ? titleOf(url, pageTitle ?? "") : tab.title;
    if (moved) this.syncWatches();
    this.planList(id);
    this.changed();
  }

  // --- watches and lists ----------------------------------------------------------------

  /** A watch for every posting a loaded tab shows; one no tab shows any more ends. */
  private syncWatches(): void {
    const open = new Set(
      this.tabs
        .filter((tab) => this.live.get(tab.id)?.label)
        .map((tab) => openPosting(tab.url))
        .filter((key): key is string => Boolean(key)),
    );
    for (const [key, watch] of this.watches) {
      if (open.has(key)) continue;
      watch.end();
      this.watches.delete(key);
    }
    for (const key of open) {
      if (this.watches.has(key)) continue;
      const watch = new Watch(
        key,
        (question) => this.ask(key, question),
        () => this.tabs.find((tab) => openPosting(tab.url) === key)?.url ?? "",
        () => this.watchListeners.forEach((listener) => listener()),
        (state, event) => this.alert(state, event),
      );
      this.watches.set(key, watch);
      watch.start();
    }
    this.watchListeners.forEach((listener) => listener());
  }

  /** A list tab refreshes every few minutes, never while someone is using it on screen. */
  private planList(id: string): void {
    const tab = this.tabs.find((t) => t.id === id);
    const live = this.live.get(id);
    if (!tab || !live) return;
    const list = kindOf(tab.url) === "list" ? tab.url : null;
    if (list === (live.list?.url ?? null)) return;
    clearTimeout(live.list?.timer);
    live.list = null;
    if (list) this.listIn(id, live, list, LIST_CHECK_MS + Math.random() * LIST_CHECK_JITTER_MS);
  }

  private listIn(id: string, live: Live, url: string, wait: number): void {
    live.list = { url, at: Date.now() + wait, timer: setTimeout(() => this.listDue(id), wait) };
  }

  private listDue(id: string): void {
    const live = this.live.get(id);
    if (!live?.list || !live.label) return;
    const idle = Date.now() - live.lastUse;
    if (this.activeId === id && this.room && idle < IN_USE_MS) {
      this.listIn(id, live, live.list.url, IN_USE_MS - idle);
      this.changed();
      return;
    }
    // The page that comes back says so, and plans the next one.
    live.list = null;
    void runIn(live.label, refreshScript());
  }

  private changed(): void {
    const tabs = this.tabs.map((tab): TabView => {
      const live = this.live.get(tab.id);
      return {
        ...tab,
        kind: kindOf(tab.url),
        posting: postingOf(tab.url),
        loading: live?.loading ?? false,
        problem: live?.problem ?? null,
        capture: live?.captureView ?? NO_CAPTURE,
        nextCheck: live?.list?.at ?? null,
      };
    });
    this.view = { tabs, active: tabs.find((tab) => tab.id === this.activeId) ?? null };
    saveTabs(this.tabs.map(({ id, url, title }) => ({ id, url, title })));
    this.listeners.forEach((listener) => listener());
  }
}

export const upworkBrowser = new UpworkBrowser();

const NONE: BrowserView = { tabs: [], active: null };

export function useUpworkBrowser(): BrowserView {
  return useSyncExternalStore(upworkBrowser.subscribe, upworkBrowser.get, () => NONE);
}

/** The client watch on a posting open in a tab; null when no tab has it loaded. */
export function useWatch(posting: string | null): WatchView | null {
  return useSyncExternalStore(
    upworkBrowser.subscribeWatches,
    () => upworkBrowser.watchView(posting),
    () => null,
  );
}
