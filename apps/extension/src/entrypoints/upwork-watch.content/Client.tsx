import { ChevronDown, LoaderCircle, RotateCw, UserSearch } from "lucide-react";
import { useState } from "react";

import type { ClientLinkedIn } from "@/lib/client-finder";
import type { WatchState } from "@/lib/upwork-watch";

import { CopyButton } from "./Copy";
import { ago, elapsed } from "./time";

const SURE = { high: "Sure", medium: "Likely", low: "A lead", none: "Unknown" } as const;

/**
 * Who the posting's client is, on the watch card: one row until opened, then
 * their LinkedIn (or, when only the company is known, its top people's) to
 * open or copy, and the clues from the page that led there. The answer is the
 * shared posting's, so a teammate's lookup shows here too, running and found.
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
  const searcher = search?.running && search.by && !search.by.you ? search.by.name : null;
  const profiles = found?.linkedin ?? [];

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
        title={found ? (open ? "Hide the client" : "Show the client") : "Read this page and search the web for the client's LinkedIn"}
      >
        {running ? <LoaderCircle className="spin teal" /> : <UserSearch className="teal" />}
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
          {running
            ? elapsed(search ? Date.parse(search.started_at) : now, now)
            : found
              ? profiles.length
                ? `${profiles.length} LinkedIn`
                : SURE[found.confidence]
              : error
                ? "Try again"
                : "Find"}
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
            <span className="cl-who">{[found.person, found.company].filter(Boolean).join(" · ") || "Not identified"}</span>
          </div>
          {found.summary && (
            <p className="cl-summary" title={found.summary}>
              <span>{found.summary}</span>
            </p>
          )}
          {profiles.length ? (
            <ol className="pf-list" data-stale={running}>
              {profiles.map((profile, index) => (
                <Profile key={profile.url} profile={profile} index={index} />
              ))}
            </ol>
          ) : (
            <p className="cl-none">No LinkedIn profile found.</p>
          )}
          {found.clues.length > 0 && (
            <ul className="cl-clues" aria-label="Clues from the page">
              {found.clues.map((clue, index) => (
                <li key={clue} title={clue} style={{ animationDelay: `${index * 22}ms` }}>
                  {clue}
                </li>
              ))}
            </ul>
          )}
          <div className="fold-foot">
            <span className="fold-note">
              Found by {found.found_by?.you ? "you" : (found.found_by?.name ?? "a teammate")}{" "}
              {ago(Date.parse(found.found_at), now)}
            </span>
            {profiles.length > 0 && (
              <CopyButton text={profiles.map((p) => p.url).join("\n")} label="Copy all LinkedIn links" />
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

function Profile({ profile, index }: { profile: ClientLinkedIn; index: number }) {
  const name = profile.name || decodeURIComponent(profile.url.split("/").pop() ?? "");
  return (
    <li className="pf-item" style={{ animationDelay: `${index * 22}ms` }} title={profile.why || undefined}>
      <a className="cl-link" href={profile.url} target="_blank" rel="noreferrer">
        <span className="cl-in" data-kind={profile.kind} aria-hidden>
          in
        </span>
        <span className="pf-text">
          <span className="pf-name">{name}</span>
          <span className="pf-where">
            {profile.role || (profile.kind === "company" ? "Company page" : "Person")}
            {!profile.seen && (
              <span className="cl-unsure" title="No search result showed this address. Check it before you use it.">
                Unconfirmed
              </span>
            )}
          </span>
        </span>
      </a>
      <span className="pf-acts">
        <CopyButton text={profile.url} label={`Copy ${name}'s LinkedIn`} />
      </span>
    </li>
  );
}
