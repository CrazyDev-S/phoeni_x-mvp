"use client";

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
import Link from "next/link";
import { useState, type ReactNode } from "react";

import { CopyButton } from "@/components/freelancing/profile-writing";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { request } from "@/lib/api";
import { linkedinOf, type ChannelType, type ClientChannel, type ClientContact, type FoundEmail } from "@/lib/client-finder";
import { cn } from "@/lib/utils";

import { initials } from "./side-parts";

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

function Mark({ type, className }: { type: ChannelType; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "bg-brand/12 text-brand-ink grid size-4 shrink-0 place-items-center rounded text-[9px] font-bold [&_svg]:size-2.5",
        className,
      )}
    >
      {CHANNEL[type].mark}
    </span>
  );
}

/** The collapsed row's hint: which ways there are, at a glance, and how many. */
export function Marks({ contacts }: { contacts: ClientContact[] }) {
  const all = contacts.flatMap((contact) => contact.channels);
  const types = ORDER.filter((type) => all.some((channel) => channel.type === type));
  return (
    <span className="flex items-center gap-0.5" title={types.map((type) => CHANNEL[type].label).join(", ")}>
      {types.slice(0, 4).map((type) => (
        <Mark key={type} type={type} />
      ))}
      <span className="ml-1">{all.length}</span>
    </span>
  );
}

/** A contact as text to paste anywhere: name and role, then a line per way to reach them. */
export function contactText(contact: ClientContact): string {
  const head = [contact.name || (contact.kind === "company" ? "The company" : "Unnamed"), contact.role].filter(Boolean);
  const lines = contact.channels.map(
    (channel) => `${CHANNEL[channel.type].label}: ${copied(channel)}${channel.seen ? "" : " (unconfirmed)"}`,
  );
  lines.push(...contact.emails.map((found) => `Email: ${found.address} (${found.status ?? "verified"})`));
  return [head.join(" · "), ...lines].join("\n");
}

function copied(channel: ClientChannel): string {
  if (AS_WRITTEN.has(channel.type) || (channel.type === "whatsapp" && channel.value.startsWith("+"))) return channel.value;
  return channel.url && !channel.url.startsWith("skype:") ? channel.url : channel.value;
}

/**
 * One contact: who they are, then every way to reach them as chips that open
 * with one click, each with its own copy. A person with a LinkedIn profile, or
 * a full name and the company's domain, also gets the email finder.
 */
export function ContactCard({ contact, domain, index }: { contact: ClientContact; domain: string; index: number }) {
  const person = contact.kind === "person";
  const who = { linkedin: linkedinOf(contact), name: person ? contact.name : "", domain };
  const finder = useEmails(who, contact.emails);
  const canFind = person && findable(who);
  const name = contact.name || (person ? "Unnamed" : "The company");
  // An address the email finder has is shown there, with its status: not again as a chip.
  const listed = new Set(finder.emails.map((found) => found.address));
  const chips = contact.channels.filter((c) => !(c.type === "email" && listed.has(c.value)));

  return (
    <li
      className="animate-in fade-in-0 slide-in-from-left-1 space-y-1.5 duration-200"
      style={{ animationDelay: `${index * 40}ms`, animationFillMode: "both" }}
    >
      <div className="flex items-center gap-2" title={contact.why || undefined}>
        <span
          aria-hidden
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-semibold",
            person ? "bg-brand/12 text-brand-ink" : "bg-muted text-muted-foreground",
          )}
        >
          {person ? initials(name) : <Building2 className="size-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{name}</span>
          <span className="text-muted-foreground block truncate text-[11px]">
            {contact.role || (person ? "Person" : "Company")}
          </span>
        </span>
        {canFind && !finder.emails.length && (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => void finder.find()}
            disabled={finder.busy}
            aria-label="Find their email"
            title="Find their email: their company's address pattern first, then your email services"
            className="text-muted-foreground"
          >
            {finder.busy ? <Spinner /> : <Mail />}
          </Button>
        )}
        <CopyButton text={contactText(contact)} />
      </div>

      {chips.length > 0 && (
        <ul className="flex flex-wrap gap-1 pl-9" aria-label={`Ways to reach ${name}`}>
          {chips.map((channel) => (
            <Chip key={`${channel.type}:${channel.value}`} channel={channel} />
          ))}
        </ul>
      )}
      {canFind && <EmailList {...finder} />}
    </li>
  );
}

function Chip({ channel }: { channel: ClientChannel }) {
  const { label } = CHANNEL[channel.type];
  const where = hostOf(channel.source);
  const title = channel.seen
    ? `${label}: ${channel.value}${where ? `\nSeen on ${where}` : ""}`
    : `${label}: ${channel.value}\nUnconfirmed: no page we could open showed this. Check it before you use it.`;
  const body = (
    <>
      <Mark type={channel.type} />
      <span className="max-w-40 truncate">{channel.value}</span>
    </>
  );
  // mailto:, tel: and skype: hand over to an app; web links open in your browser.
  return (
    <li
      className={cn(
        "group/chip bg-muted/60 hover:bg-muted flex h-6 items-center rounded-md border text-[11.5px] transition-colors",
        !channel.seen && "border-dashed opacity-80",
      )}
    >
      {channel.url ? (
        <a href={channel.url} target="_blank" rel="noreferrer" title={title} className="flex items-center gap-1 pr-1 pl-1">
          {body}
        </a>
      ) : (
        <span title={title} className="flex items-center gap-1 pr-1 pl-1">
          {body}
        </span>
      )}
      <CopyButton text={copied(channel)} className="size-5 opacity-60 group-hover/chip:opacity-100" />
    </li>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// --- the email finder -------------------------------------------------------------------

interface Person {
  linkedin: string | null;
  name: string;
  domain: string;
}

/** Our own finder needs a first and last name and the company's domain; the services, a LinkedIn profile. */
function findable(person: Person): boolean {
  return Boolean(person.linkedin || (person.domain && person.name.trim().includes(" ")));
}

const STATUS = {
  verified: { label: "Verified", why: "checked" },
  likely: { label: "Likely", why: "the company's address pattern, not checked" },
} as const;

/**
 * A person's emails. What anyone on the team found comes with the posting
 * (`known`); otherwise one click runs the server's finder.
 */
function useEmails(person: Person, known: FoundEmail[]) {
  const [mine, setMine] = useState<FoundEmail[] | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<{ text: string; settings: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const find = async () => {
    setBusy(true);
    setNote("");
    setProblem(null);
    try {
      const out = await request<{ emails: FoundEmail[]; note: string }>("/api/v1/shared/email-finder/find", {
        method: "POST",
        body: JSON.stringify({ linkedin_url: person.linkedin, name: person.name, domain: person.domain }),
      });
      setMine(out.emails);
      setNote(out.note);
    } catch (e) {
      // 409: no keys yet, so the message opens Settings.
      setProblem({
        text: e instanceof Error ? e.message : "Could not reach PhoeniX.",
        settings: (e as { status?: number })?.status === 409,
      });
    } finally {
      setBusy(false);
    }
  };

  return { emails: known.length ? known : (mine ?? []), note, problem, busy, find };
}

function EmailList({ emails, note, problem }: ReturnType<typeof useEmails>) {
  if (emails.length) {
    return (
      <ul className="space-y-0.5 pl-9">
        {emails.map((found) => (
          <li
            key={found.address}
            className="flex items-center gap-1.5 text-[12px]"
            title={`${found.kind === "work" ? "Work" : "Personal"} email · ${STATUS[found.status ?? "verified"].why} · ${found.service}`}
          >
            <a href={`mailto:${found.address}`} className="min-w-0 truncate font-medium hover:underline">
              {found.address}
            </a>
            <span
              className={cn(
                "shrink-0 rounded px-1 text-[10px] font-semibold",
                (found.status ?? "verified") === "verified" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
              )}
            >
              {STATUS[found.status ?? "verified"].label}
            </span>
            <span className="text-muted-foreground min-w-0 flex-1 truncate text-[10.5px]">{found.service}</span>
            <CopyButton text={found.address} className="size-5" />
          </li>
        ))}
      </ul>
    );
  }
  if (problem) {
    return (
      <p className="text-destructive pl-9 text-[11.5px]">
        {problem.settings ? (
          <Link href="/settings?tab=email-finder" className="underline-offset-2 hover:underline">
            {problem.text}
          </Link>
        ) : (
          problem.text
        )}
      </p>
    );
  }
  return note ? <p className="text-muted-foreground pl-9 text-[11.5px]">{note}</p> : null;
}
