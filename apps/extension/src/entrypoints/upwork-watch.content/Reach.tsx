import {
  Building2,
  CalendarClock,
  Camera,
  CodeXml,
  Gamepad2,
  Globe,
  Link2,
  Mail,
  MessageCircle,
  Music,
  Phone,
  Play,
  Send,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  type ChannelType,
  type ClientChannel,
  type ClientContact,
  linkedinOf,
} from "@/lib/client-finder";

import { CopyButton } from "./Copy";
import { EmailButton, EmailList, findable, useEmails } from "./Emails";

/** Each channel's name and mark: the brand's own letter where it has one, else the closest icon. In display order. */
const CHANNEL: Record<ChannelType, { label: string; mark: ReactNode }> = {
  linkedin: { label: "LinkedIn", mark: "in" },
  email: { label: "Email", mark: <Mail /> },
  whatsapp: { label: "WhatsApp", mark: <MessageCircle /> },
  telegram: { label: "Telegram", mark: <Send /> },
  phone: { label: "Phone", mark: <Phone /> },
  discord: { label: "Discord", mark: <Gamepad2 /> },
  booking: { label: "Book a call", mark: <CalendarClock /> },
  x: { label: "X", mark: "𝕏" },
  instagram: { label: "Instagram", mark: <Camera /> },
  facebook: { label: "Facebook", mark: "f" },
  github: { label: "GitHub", mark: <CodeXml /> },
  youtube: { label: "YouTube", mark: <Play /> },
  tiktok: { label: "TikTok", mark: <Music /> },
  skype: { label: "Skype", mark: "S" },
  website: { label: "Website", mark: <Globe /> },
  other: { label: "Other", mark: <Link2 /> },
};
const ORDER = Object.keys(CHANNEL) as ChannelType[];
// Values a freelancer pastes as they are; for the rest the link is what's worth copying.
const AS_WRITTEN = new Set<ChannelType>(["email", "phone"]);

function Mark({ type }: { type: ChannelType }) {
  return (
    <span className="ch-mark" data-type={type} aria-hidden>
      {CHANNEL[type].mark}
    </span>
  );
}

/** The collapsed row's hint: which ways there are, at a glance, and how many. */
export function Marks({ contacts }: { contacts: ClientContact[] }) {
  const all = contacts.flatMap((contact) => contact.channels);
  const types = ORDER.filter((type) =>
    all.some((channel) => channel.type === type),
  );
  return (
    <span
      className="ch-marks"
      title={types.map((type) => CHANNEL[type].label).join(", ")}
    >
      {types.slice(0, 4).map((type) => (
        <Mark key={type} type={type} />
      ))}
      <span className="ch-count">{all.length}</span>
    </span>
  );
}

export function channelCount(contacts: ClientContact[]): number {
  return contacts.reduce((sum, contact) => sum + contact.channels.length, 0);
}

/**
 * One contact: who they are, then every way to reach them as chips that open
 * with one click, each with its own copy. A person with a LinkedIn profile,
 * or a full name and the company's domain, also gets the email finder.
 */
export function Contact({
  contact,
  index,
  domain,
}: {
  contact: ClientContact;
  index: number;
  domain: string;
}) {
  const person = contact.kind === "person";
  const who = {
    linkedin: linkedinOf(contact),
    name: person ? contact.name : "",
    domain,
  };
  const { emails, note, problem, busy, find } = useEmails(who, contact.emails);
  const canFind = person && findable(who);
  const name = contact.name || (person ? "Unnamed" : "The company");
  // An address the email finder has is shown there, with its status: not again as a chip.
  const listed = new Set(emails.map((found) => found.address));
  const chips = contact.channels.filter(
    (c) => !(c.type === "email" && listed.has(c.value)),
  );
  return (
    <li className="ct" style={{ animationDelay: `${index * 40}ms` }}>
      <div className="pf-item" title={contact.why || undefined}>
        <span className="ct-who">
          <span className="ct-face" data-kind={contact.kind} aria-hidden>
            {person ? initials(name) : <Building2 />}
          </span>
          <span className="pf-text">
            <span className="pf-name">{name}</span>
            <span className="pf-where">
              {contact.role || (person ? "Person" : "Company")}
            </span>
          </span>
        </span>
        {canFind && !emails.length && (
          <EmailButton busy={busy} onFind={() => void find()} />
        )}
        <span className="pf-acts">
          <CopyButton
            text={contactText(contact)}
            label={`Copy every way to reach ${name}`}
          />
        </span>
      </div>
      {chips.length > 0 && (
        <ul className="ch-list" aria-label={`Ways to reach ${name}`}>
          {chips.map((channel, i) => (
            <Chip
              key={`${channel.type}:${channel.value}`}
              channel={channel}
              index={i}
            />
          ))}
        </ul>
      )}
      {canFind && <EmailList emails={emails} note={note} problem={problem} />}
    </li>
  );
}

function Chip({ channel, index }: { channel: ClientChannel; index: number }) {
  const { label } = CHANNEL[channel.type];
  const where = hostOf(channel.source);
  const title = channel.seen
    ? `${label}: ${channel.value}${where ? `\nSeen on ${where}` : ""}`
    : `${label}: ${channel.value}\nUnconfirmed: no page we could open showed this. Check it before you use it.`;
  const body = (
    <>
      <Mark type={channel.type} />
      <span className="ch-value">{channel.value}</span>
    </>
  );
  // mailto:, tel: and skype: hand over to an app; only web links get a tab.
  const web = channel.url.startsWith("http");
  return (
    <li
      className="ch"
      data-seen={channel.seen}
      style={{ animationDelay: `${index * 28}ms` }}
    >
      {channel.url ? (
        <a
          className="ch-open"
          href={channel.url}
          target={web ? "_blank" : undefined}
          rel={web ? "noreferrer" : undefined}
          title={title}
        >
          {body}
        </a>
      ) : (
        <span className="ch-open" title={title}>
          {body}
        </span>
      )}
      <CopyButton
        text={copied(channel)}
        label={`Copy ${label}: ${channel.value}`}
      />
    </li>
  );
}

/** A contact as text to paste anywhere: name and role, then a line per way to reach them. */
export function contactText(contact: ClientContact): string {
  const head = [
    contact.name || (contact.kind === "company" ? "The company" : "Unnamed"),
    contact.role,
  ].filter(Boolean);
  const lines = contact.channels.map(
    (channel) =>
      `${CHANNEL[channel.type].label}: ${copied(channel)}${channel.seen ? "" : " (unconfirmed)"}`,
  );
  lines.push(
    ...contact.emails.map(
      (found) => `Email: ${found.address} (${found.status ?? "verified"})`,
    ),
  );
  return [head.join(" · "), ...lines].join("\n");
}

function copied(channel: ClientChannel): string {
  if (
    AS_WRITTEN.has(channel.type) ||
    (channel.type === "whatsapp" && channel.value.startsWith("+"))
  ) {
    return channel.value;
  }
  return channel.url && !channel.url.startsWith("skype:")
    ? channel.url
    : channel.value;
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? "") : "";
  return (first + last).toUpperCase() || "?";
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
