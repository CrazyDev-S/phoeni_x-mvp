/**
 * Reading Upwork's pages: which posting an address is, the postings a page
 * lists or shows (for the shared job list), everything an open posting's page
 * holds (for the client finder), and Upwork's own store for it (for the client
 * watch).
 *
 * One copy for both places that read Upwork: the PhoeniX extension imports
 * these as they are, and the desktop app's Upwork browser runs the very same
 * functions inside its pages from `readersSource`. That is why each reader is a
 * self-contained function: its source text is all it needs.
 */
import { addresses } from "./addresses";
import { listings } from "./listings";
import { pageText } from "./page-text";
import { readUpworkJob } from "./store";

export type { CapturedJob } from "./listings";
export type { PageHarvest } from "./page-text";
export { readUpworkJob };

const at = addresses();
export const { jobKey, jobUrl, applyUrl, readsJobs, openPosting, postingIn, isApplyPage } = at;
export const { harvest, fingerprint } = listings(at);
export const { harvestPage } = pageText();

export type Readers = typeof at &
  ReturnType<typeof listings> &
  ReturnType<typeof pageText> & { readUpworkJob: typeof readUpworkJob };

/** Every reader above as one JavaScript expression, for a page to run as its own script. */
export function readersSource(): string {
  return `(() => {
  const at = (${addresses})();
  return { ...at, ...(${listings})(at), ...(${pageText})(), readUpworkJob: ${readUpworkJob} };
})()`;
}
