/**
 * What the portal may ask the extension, whether it runs in a browser tab
 * (`entrypoints/portal-bridge.content.ts`) or as the desktop app
 * (`lib/desktop-link.ts`). Each request is answered the same way:
 *   portal    -> { source: "phoenix-portal", type, id, ...payload }
 *   extension -> { source: "phoenix-extension", type: `${type}:started`, id }  at once
 *   extension -> { source: "phoenix-extension", type: `${type}:done`, id, result }  null when it failed
 *
 * "mail:hello", "mail:send", "mail:test" and "mail:check" are Email: is the
 * extension here (and which webmail tabs are open), send the outbox now, send a
 * mailbox a test email, and read how each mailbox stands (`lib/mail`). "upwork:check" is the job list's Refresh; "upwork:profile"
 * reads a freelancer's Upwork profile for the profile form (`lib/upwork-profile`);
 * "upwork:client" has the card on a posting the portal just opened find its
 * client (`lib/upwork-watch`).
 * The answers themselves are in `lib/portal-answers`.
 */
export const PORTAL_REQUESTS = [
  "upwork:check",
  "upwork:profile",
  "upwork:client",
  "mail:hello",
  "mail:send",
  "mail:test",
  "mail:check",
] as const;

export interface PortalRequest {
  source: "phoenix-portal";
  type: (typeof PORTAL_REQUESTS)[number];
  id: string;
  url?: unknown;
  mailbox?: unknown;
  mailboxes?: unknown;
}

/** Requests from a newer portal are not ours to answer: silence tells it to say so. */
export function isPortalRequest(data: unknown): data is PortalRequest {
  const request = data as Partial<PortalRequest> | null;
  return (
    request?.source === "phoenix-portal" &&
    typeof request.id === "string" &&
    (PORTAL_REQUESTS as readonly unknown[]).includes(request.type)
  );
}

export function reply(
  request: PortalRequest,
  phase: "started" | "done",
  result?: unknown,
) {
  return {
    source: "phoenix-extension",
    type: `${request.type}:${phase}`,
    id: request.id,
    result,
  };
}
