/**
 * Upwork's addresses: which posting a URL is, and which pages are read at all.
 *
 * A posting is its id, the 21 digits after "~" in every address Upwork gives
 * it ("~022124710128118594570"). The slug, the query and the page around it are
 * not. Proposals, messages, contracts and the account pages are never read:
 * what is on them is the user's own business.
 *
 * Self-contained, like every reader in this package: the desktop app runs it
 * inside its Upwork pages from its source text (`readersSource`), so nothing
 * in it may reach outside the function.
 */
export type Addresses = ReturnType<typeof addresses>;

export function addresses() {
  const ID = /~(\d{21})(?!\d)/;
  // Where postings are listed or shown.
  const JOB_PAGES = /^\/(nx\/search\/jobs|nx\/find-work|nx\/jobs|jobs\/|freelance-jobs\/|ab\/jobs\/)/;
  // A posting open in the tab: its own page, or the slide-over a search or feed
  // opens (.../details/~id). Either way it is that posting and nothing else.
  const OPEN_PAGE = /^\/(jobs|freelance-jobs|ab\/jobs)\/.*~\d{21}|\/details\/~\d{21}/;
  // Upwork's proposal form for a posting. Never read: it is the user's own draft.
  const APPLY_PAGE = /^\/nx\/proposals\/job\/~\d{21}/;

  /** The posting id in a URL or path, "022124710128118594570", or null. */
  const jobKey = (text: string | null | undefined): string | null => text?.match(ID)?.[1] ?? null;

  /** A posting's own page, from its id alone. */
  const jobUrl = (key: string): string => `https://www.upwork.com/jobs/~${key}`;

  /** Upwork's proposal form for a posting, from its id alone. */
  const applyUrl = (key: string): string => `https://www.upwork.com/nx/proposals/job/~${key}/apply/`;

  /** A page that lists or shows postings: `location`, or any parsed URL. */
  const readsJobs = (location: { hostname: string; pathname: string }): boolean =>
    location.hostname.endsWith("upwork.com") && JOB_PAGES.test(location.pathname);

  const pathOf = (url: string | undefined): string | null => {
    try {
      const parsed = new URL(url ?? "");
      return parsed.hostname === "www.upwork.com" ? parsed.pathname : null;
    } catch {
      return null;
    }
  };

  /**
   * The posting open in a tab, its own page or a search's slide-over alike, or
   * null. This is what is captured alone and what the client watch follows.
   */
  const openPosting = (url: string | undefined): string | null => {
    const path = pathOf(url);
    return path && OPEN_PAGE.test(path) ? jobKey(path) : null;
  };

  /** The one posting a tab is about (an open posting, or its proposal form), or null for a list. */
  const postingIn = (url: string | undefined): string | null => {
    const path = pathOf(url);
    return path && APPLY_PAGE.test(path) ? jobKey(path) : openPosting(url);
  };

  /** Upwork's proposal form, where a letter is pasted rather than a posting read. */
  const isApplyPage = (url: string | undefined): boolean => {
    const path = pathOf(url);
    return Boolean(path && APPLY_PAGE.test(path));
  };

  return { jobKey, jobUrl, applyUrl, readsJobs, openPosting, postingIn, isApplyPage };
}
