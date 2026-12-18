/** How the background answers each thing the portal may ask (`lib/portal-protocol`). */
import { checkAll } from "./portal-bridge";
import type { PortalRequest } from "./portal-protocol";
import { readProfile } from "./upwork-profile";
import { findClientOnOpen } from "./upwork-watch";

const ANSWERS: Record<
  PortalRequest["type"],
  (request: PortalRequest, beside?: chrome.tabs.Tab) => Promise<unknown>
> = {
  "upwork:check": () => checkAll(),
  "upwork:profile": (request, beside) =>
    readProfile(String(request.url ?? ""), beside),
  "upwork:client": (request) => findClientOnOpen(String(request.url ?? "")),
};

/** The result, or null when it could not be finished. `beside` is the portal's own tab, when it has one. */
export async function answerPortal(
  request: PortalRequest,
  beside?: chrome.tabs.Tab,
): Promise<unknown> {
  try {
    return (await ANSWERS[request.type](request, beside)) ?? null;
  } catch {
    return null;
  }
}
