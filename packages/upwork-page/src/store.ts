/**
 * Reading an Upwork posting the way Upwork's own app holds it.
 *
 * Upwork renders a posting from a Vue store (`jobDetails`): exact proposal and
 * interview counts, and `lastBuyerActivity` - the moment its client was last
 * on the posting. That store lives in the page's JS, so `readUpworkJob` runs in
 * the page's own world: the extension's MAIN world (the ISOLATED world cannot
 * see page globals), or the desktop app's Upwork browser. It reads, packs the
 * posting and its client, and returns; it never writes to the page.
 *
 * What the store *means* is the backend's business (`app.freelancing.capture`,
 * the "store" view): this file only finds it, so an Upwork rename is a server
 * fix, not a release. The text harvest of listings lives in `./listings`.
 */

/**
 * Upwork's store for the posting `key` (its 21-digit id), packed to plain JSON:
 * `{job, buyer, sands}`, or with `everything` the whole posting module (the
 * client's past reviews and other jobs too) when it fits.
 *
 * `fresh: false` reads the open page (no request to Upwork). `fresh: true`
 * loads the posting in a hidden frame of the same tab and reads that, which is
 * how a background refresh sees what changed since the page loaded; the frame
 * is removed as soon as it has been read.
 *
 * Run from its source text (`chrome.scripting.executeScript({ world: "MAIN" })`,
 * or the desktop app's `readersSource`), so it must be self-contained: no
 * imports, no closure, nothing from module scope.
 */
export function readUpworkJob(
  key: string,
  fresh: boolean,
  timeoutMs: number,
  everything = false,
): Promise<Record<string, unknown> | null> {
  type Tree = Record<string, any>;
  // Upwork's ciphertext is the id behind a "~": the id is what is compared.
  const idOf = (cipher: unknown) => String(cipher ?? "").replace(/^~/, "");
  const MAX_CHARS = 350_000;

  const storeOf = (win: any): Tree | null => {
    try {
      if (win.$nuxt?.$store?.state) return win.$nuxt.$store.state;
    } catch {}
    try {
      const root = win.document.querySelector("#__nuxt, #__layout, #app") as any;
      if (root?.__vue__?.$store?.state) return root.__vue__.$store.state;
    } catch {}
    return null;
  };

  const isThisPosting = (details: Tree | undefined): details is Tree => {
    const job = details?.job;
    return idOf(job?.ciphertext ?? job?.cipherText) === key && job?.clientActivity?.totalApplicants !== undefined;
  };

  // The jobDetails module holding this posting, wherever this build of Upwork
  // mounts it. A search page can hold another posting's too: only the id decides.
  const detailsIn = (root: unknown): Tree | null => {
    const queue: unknown[] = [root];
    const seen = new Set<unknown>();
    for (let steps = 0; queue.length && steps < 4000; steps++) {
      const node = queue.shift() as Tree;
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      if (isThisPosting(node.jobDetails)) return node.jobDetails;
      for (const k in node) if (node[k] && typeof node[k] === "object") queue.push(node[k]);
    }
    return null;
  };

  const read = (win: any): Tree | null => {
    // A page that just loaded has its server-rendered snapshot; a page that has
    // been navigated in-app has only its live store.
    const roots = fresh ? [win.__NUXT__, storeOf(win)] : [storeOf(win), win.__NUXT__];
    for (const root of roots) {
      const details = root ? detailsIn(root) : null;
      if (details) return details;
    }
    return null;
  };

  const pack = (details: Tree): Record<string, unknown> | null => {
    const narrow = [["job", "buyer", "sands"], ["job", "buyer"]];
    for (const keys of everything ? [Object.keys(details), ...narrow] : narrow) {
      const picked: Tree = {};
      for (const k of keys) if (details[k] != null) picked[k] = details[k];
      const seen = new WeakSet<object>();
      const json = JSON.stringify(picked, (_k, value) => {
        if (value && typeof value === "object") {
          if (seen.has(value)) return undefined;
          seen.add(value);
        }
        return value;
      });
      if (json.length <= MAX_CHARS) return JSON.parse(json);
    }
    return null;
  };

  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    let frame: HTMLIFrameElement | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let done = false;

    const finish = (value: Record<string, unknown> | null) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      frame?.remove();
      resolve(value);
    };
    const attempt = () => {
      try {
        const win = fresh ? frame?.contentWindow : window;
        const details = win ? read(win) : null;
        if (details) return finish(pack(details));
      } catch {
        // A frame Upwork refused to render same-origin cannot be read at all.
        if (fresh) return finish(null);
      }
      if (Date.now() > deadline) finish(null);
    };

    if (fresh) {
      frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText =
        "position:absolute;left:-99999px;top:-99999px;width:1px;height:1px;opacity:0;border:0;pointer-events:none";
      // Background tabs throttle timers; the load event still fires on time.
      frame.addEventListener("load", attempt);
      frame.src = `${location.origin}/jobs/~${key}`;
      (document.body ?? document.documentElement).appendChild(frame);
    }
    timer = setInterval(attempt, 300);
    attempt();
  });
}
