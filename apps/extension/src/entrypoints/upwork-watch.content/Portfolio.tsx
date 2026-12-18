import {
  Check,
  ChevronDown,
  ExternalLink,
  FolderSearch,
  Globe,
  LoaderCircle,
  RotateCw,
  Smartphone,
} from "lucide-react";
import { useState } from "react";

import { usePicks, where, type PortfolioLink } from "@/lib/portfolio";
import type { WatchState } from "@/lib/upwork-watch";

import { CopyButton } from "./Copy";
import { ago, elapsed } from "./time";

/**
 * The posting's related portfolio, on the watch card: one row until opened,
 * then live products like the client's to open, copy into the proposal form,
 * or pick for the writer below to cite in its next draft. The list is the
 * shared posting's, so a teammate's search shows here too, running and found.
 */
export function Portfolio({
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
  const [picked, setPicked] = usePicks(state.job_id);
  const [starting, setStarting] = useState(false);
  const { portfolio, portfolio_search: search } = state;
  const links = portfolio?.links ?? [];
  const running = starting || Boolean(search?.running);
  const error = running ? null : search?.error;
  const searcher =
    search?.running && search.by && !search.by.you ? search.by.name : null;
  const isPicked = (link: PortfolioLink) =>
    picked.some((p) => p.url === link.url);
  // Kept in the list's order, so the draft cites them best first.
  const toggle = (link: PortfolioLink) =>
    setPicked(
      links.filter((l) => (l.url === link.url ? !isPicked(l) : isPicked(l))),
    );

  const find = async () => {
    onOpen(true);
    // A new list may not hold the links picked from the old one.
    setPicked([]);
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
        data-quiet={links.length > 0}
        aria-expanded={links.length ? open : undefined}
        disabled={!links.length && running}
        onClick={() => (links.length ? onOpen(!open) : void find())}
        title={
          links.length
            ? open
              ? "Hide the links"
              : "Show the links"
            : "Find live products like this job"
        }
      >
        {running ? (
          <LoaderCircle className="spin teal" />
        ) : (
          <FolderSearch className="teal" />
        )}
        <span className="row-title">
          {running
            ? searcher
              ? `${searcher} is searching`
              : "Searching the web"
            : "Related portfolio"}
        </span>
        <span className="row-meta">
          {running
            ? elapsed(search ? Date.parse(search.started_at) : now, now)
            : links.length
              ? `${links.length} ${portfolio?.kind === "mobile" ? "apps" : "sites"}`
              : error
                ? "Try again"
                : "Find"}
        </span>
        {picked.length > 0 && (
          <span
            key={picked.length}
            className="row-badge"
            title={`${picked.length} picked for your next draft`}
          >
            {picked.length}
          </span>
        )}
        {links.length > 0 && (
          <ChevronDown className="row-chev" data-open={open} />
        )}
      </button>

      {error && <p className="row-error">{error}</p>}

      {open && links.length > 0 && (
        <div className="fold">
          {portfolio?.match && (
            <p className="pf-match" title={portfolio.match}>
              {portfolio.match}
            </p>
          )}
          <ol className="pf-list" data-stale={running}>
            {links.map((link, index) => (
              <Item
                key={link.url}
                link={link}
                index={index}
                on={isPicked(link)}
                onToggle={() => toggle(link)}
              />
            ))}
          </ol>
          <div className="fold-foot">
            <span className="fold-note">
              {picked.length ? (
                <>
                  {picked.length} picked for your next draft ·{" "}
                  <button
                    type="button"
                    className="link"
                    onClick={() => setPicked([])}
                  >
                    Clear
                  </button>
                </>
              ) : (
                `Found by ${portfolio?.found_by?.you ? "you" : (portfolio?.found_by?.name ?? "a teammate")} ${ago(Date.parse(portfolio!.found_at), now)}`
              )}
            </span>
            <CopyButton
              text={links.map((l) => l.url).join("\n")}
              label="Copy all links"
            />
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

function Item({
  link,
  index,
  on,
  onToggle,
}: {
  link: PortfolioLink;
  index: number;
  on: boolean;
  onToggle: () => void;
}) {
  const place = where(link.url);
  const Icon = place.store ? Smartphone : Globe;
  return (
    <li
      className="pf-item"
      data-on={on}
      style={{ animationDelay: `${index * 22}ms` }}
    >
      <label className="pf-pick">
        <input
          type="checkbox"
          checked={on}
          onChange={onToggle}
          aria-label={`Use ${link.name} in your draft`}
        />
        <span className="pf-box" aria-hidden>
          <Check />
        </span>
        <span className="pf-text">
          <span className="pf-name">{link.name}</span>
          <span className="pf-where">
            <Icon />
            {place.label}
          </span>
        </span>
      </label>
      <span className="pf-acts">
        <CopyButton text={link.url} label={`Copy ${link.name}'s link`} />
        <a
          className="icon"
          href={link.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${link.name}`}
          title="Open"
        >
          <ExternalLink />
        </a>
      </span>
    </li>
  );
}
