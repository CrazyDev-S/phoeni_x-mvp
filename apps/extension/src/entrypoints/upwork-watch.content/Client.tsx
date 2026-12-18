import {
  ChevronDown,
  LoaderCircle,
  Mail,
  RotateCw,
  UserSearch,
} from "lucide-react";
import { useEffect, useState } from "react";

import { getSettings } from "@/lib/api";

import type { WatchState } from "@/lib/upwork-watch";

import { CopyButton } from "./Copy";
import { Contact, contactText, channelCount, Marks } from "./Reach";
import { ago, elapsed } from "./time";

const SURE = {
  high: "Sure",
  medium: "Likely",
  low: "A lead",
  none: "Unknown",
} as const;

/**
 * Who the posting's client is, on the watch card: one row until opened, then
 * each contact (who posted, or the company's top people, and the company
 * itself) with every way to reach them, and the clues from the page that led
 * there. The answer is the shared posting's, so a teammate's lookup shows here
 * too, running and found.
 */
export function Client({
  state,
  now,
  open,
  onOpen,
  onFind,
}: {
  state: WatchState;
  now: number;
  open: boolean;
  onOpen: (open: boolean) => void;
  onFind: () => Promise<void>;
}) {
  const [starting, setStarting] = useState(false);
  const { client_identity: found, client_search: search } = state;
  const running = starting || Boolean(search?.running);
  const error = running ? null : search?.error;
  const searcher =
    search?.running && search.by && !search.by.you ? search.by.name : null;
  const contacts = found?.contacts ?? [];
  const ways = channelCount(contacts);
  // Email in the portal: pick a found address or type one, sent from the user's own webmail tab.
  const [portalUrl, setPortalUrl] = useState("");
  useEffect(
    () => void getSettings().then((s) => setPortalUrl(s.portalUrl)),
    [],
  );

  const find = async () => {
    onOpen(true);
    setStarting(true);
    try {
      await onFind();
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="tool">
      <button
        type="button"
        className="row"
        data-running={running}
        data-quiet={Boolean(found)}
        aria-expanded={found ? open : undefined}
        disabled={!found && running}
        onClick={() => (found ? onOpen(!open) : void find())}
        title={
          found
            ? open
              ? "Hide the client"
              : "Show the client"
            : "Read this page and search the web for the client and every way to reach them"
        }
      >
        {running ? (
          <LoaderCircle className="spin teal" />
        ) : (
          <UserSearch className="teal" />
        )}
        <span className="row-title">
          {running
            ? searcher
              ? `${searcher} is searching`
              : "Finding the client"
            : found
              ? found.person || found.company || "Client not identified"
              : "Find the client"}
        </span>
        <span className="row-meta">
          {running ? (
            elapsed(search ? Date.parse(search.started_at) : now, now)
          ) : found ? (
            ways ? (
              <Marks contacts={contacts} />
            ) : (
              SURE[found.confidence]
            )
          ) : error ? (
            "Try again"
          ) : (
            "Find"
          )}
        </span>
        {found && <ChevronDown className="row-chev" data-open={open} />}
      </button>

      {error && <p className="row-error">{error}</p>}

      {open && found && (
        <div className="fold">
          <div className="cl-head">
            <span className="cl-sure" data-level={found.confidence}>
              {SURE[found.confidence]}
            </span>
            <span className="cl-who">
              {[found.person, found.company].filter(Boolean).join(" · ") ||
                "Not identified"}
            </span>
          </div>
          {found.summary && (
            <p className="cl-summary" title={found.summary}>
              <span>{found.summary}</span>
            </p>
          )}
          {contacts.length ? (
            <ol className="pf-list ct-list" data-stale={running}>
              {contacts.map((contact, index) => (
                <Contact
                  key={`${contact.kind}:${contact.name}:${index}`}
                  contact={contact}
                  index={index}
                  domain={found.domain ?? ""}
                />
              ))}
            </ol>
          ) : (
            <p className="cl-none">No way to reach them found.</p>
          )}
          {found.clues.length > 0 && (
            <ul className="cl-clues" aria-label="Clues from the page">
              {found.clues.map((clue, index) => (
                <li
                  key={clue}
                  title={clue}
                  style={{ animationDelay: `${index * 22}ms` }}
                >
                  {clue}
                </li>
              ))}
            </ul>
          )}
          <div className="fold-foot">
            <span className="fold-note">
              Found by{" "}
              {found.found_by?.you
                ? "you"
                : (found.found_by?.name ?? "a teammate")}{" "}
              {ago(Date.parse(found.found_at), now)}
            </span>
            {ways > 0 && (
              <CopyButton
                text={contacts.map(contactText).join("\n\n")}
                label="Copy every way to reach them"
              />
            )}
            {portalUrl && (
              <a
                className="icon"
                href={`${portalUrl}/freelancing/email?job=${state.job_id}`}
                target="_blank"
                rel="noreferrer"
                aria-label="Email them"
                title="Email them: pick or type the address, and it goes from your own Gmail or Outlook tab"
              >
                <Mail />
              </a>
            )}
            <button
              type="button"
              className="icon"
              onClick={() => void find()}
              disabled={running}
              aria-label="Find again"
              title="Find again"
            >
              <RotateCw className={running ? "spin" : undefined} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
