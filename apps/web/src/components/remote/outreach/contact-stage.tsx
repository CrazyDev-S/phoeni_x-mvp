"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FileText, Play, RotateCcw, Send, SkipForward, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { Panel, PanelHead } from "@/components/panel";
import { CompanyCard } from "@/components/remote/outreach/company-card";
import { MARK } from "@/components/remote/outreach/contact-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import {
  type Contact,
  type ContactRow,
  LIVE,
  PHASES,
  contactKey,
  listKey,
  outreach,
  phaseLabel,
} from "@/lib/outreach";
import { tailoredPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

/** One contact: who it is, the company behind it, and the email for it. */
export function ContactStage({ listId, row, canSend }: { listId: string; row: ContactRow; canSend: boolean }) {
  const client = useQueryClient();
  const { data: contact, error } = useQuery({
    queryKey: contactKey(row.id),
    queryFn: () => outreach.contact(row.id),
    refetchInterval: (q) => (LIVE.includes(q.state.data?.status ?? row.status) ? 2000 : false),
  });
  // The list's row moves first (it is polled); follow it.
  useEffect(() => {
    if (contact && contact.status !== row.status) void client.invalidateQueries({ queryKey: contactKey(row.id) });
  }, [client, contact, row.status, row.id]);

  const settle = (next?: Contact) => {
    if (next) client.setQueryData(contactKey(row.id), next);
    void client.invalidateQueries({ queryKey: listKey(listId) });
  };
  const change = useMutation({
    mutationFn: (body: Parameters<typeof outreach.changeContact>[1]) => outreach.changeContact(row.id, body),
    onSuccess: settle,
  });
  const redo = useMutation({ mutationFn: (research: boolean) => outreach.redo(row.id, research), onSuccess: settle });
  const prepare = useMutation({ mutationFn: () => outreach.prepare(listId, [row.id]), onSuccess: () => settle() });
  const send = useMutation({
    mutationFn: async (draft: { subject: string; body: string } | null) => {
      if (draft) await outreach.changeContact(row.id, draft);
      return outreach.send(listId, [row.id]);
    },
    onSuccess: () => {
      settle();
      void client.invalidateQueries({ queryKey: contactKey(row.id) });
    },
  });
  const hold = useMutation({
    mutationFn: () => outreach.hold(listId, [row.id]),
    onSuccess: () => {
      settle();
      void client.invalidateQueries({ queryKey: contactKey(row.id) });
    },
  });

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!contact) return <Skeleton className="h-96 w-full" />;

  const problem = (change.error ?? redo.error ?? prepare.error ?? send.error ?? hold.error) as Error | null;
  const busy = change.isPending || redo.isPending || prepare.isPending || send.isPending || hold.isPending;
  const { Icon, tone, label } = MARK[contact.status];
  const hasDraft = Boolean(contact.body);
  const done = contact.status === "sent" || contact.status === "sending";

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{contact.full_name || contact.email}</h2>
          <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
            <Icon className={cn("size-3.5 shrink-0", tone)} />
            <span className="truncate">
              {[contact.full_name ? contact.email : "", contact.job_title, contact.company, statusLine(contact, label)]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </p>
        </div>
        {contact.tailored_resume_id && (
          <Button asChild size="sm" variant="outline">
            <Link href={tailoredPath(contact.tailored_resume_id)}>
              <FileText />
              Resume
            </Link>
          </Button>
        )}
        {!done && contact.status !== "preparing" && contact.status !== "queued" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => change.mutate({ skipped: contact.status !== "skipped" })}
          >
            {contact.status === "skipped" ? <Undo2 /> : <SkipForward />}
            {contact.status === "skipped" ? "Include" : "Skip"}
          </Button>
        )}
      </div>

      {problem && <ErrorAlert>{problem.message}</ErrorAlert>}
      {contact.problem && contact.status !== "skipped" && (
        <p
          className={cn(
            "rounded-md border px-3 py-2 text-[13px]",
            contact.status === "failed" ? "border-destructive/30 bg-destructive/8" : "border-warning/40 bg-warning/10",
          )}
        >
          {contact.problem}
        </p>
      )}

      {contact.status === "preparing" ? (
        <Steps phase={contact.phase} />
      ) : !hasDraft ? (
        <Who
          key={contact.id}
          contact={contact}
          busy={busy}
          onSave={(body) => change.mutate(body)}
          action={
            contact.status === "skipped" ? null : (
              <Button
                variant="brand"
                disabled={busy}
                onClick={() => (contact.status === "failed" ? redo.mutate(false) : prepare.mutate())}
              >
                {busy ? <Spinner /> : <Play />}
                {contact.status === "failed" ? "Try again" : "Prepare this one"}
              </Button>
            )
          }
        />
      ) : (
        <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <Draft
            key={`${contact.id}:${contact.subject}:${contact.body.length}`}
            contact={contact}
            busy={busy}
            canSend={canSend}
            onSave={(draft) => change.mutate(draft)}
            onSend={(draft) => send.mutate(draft)}
            onHold={() => hold.mutate()}
            onRewrite={() => redo.mutate(false)}
          />
          {contact.research && (
            <CompanyCard
              research={contact.research}
              busy={busy}
              onResearch={done || contact.status === "queued" ? undefined : () => redo.mutate(true)}
            />
          )}
        </div>
      )}
    </div>
  );
}

function statusLine(contact: Contact, label: string): string {
  if (contact.status === "sent" && contact.sent_at) return `Sent ${formatDateTime(contact.sent_at)} from ${contact.sent_from}`;
  if (contact.status === "preparing") return phaseLabel(contact.phase);
  return label;
}

/** Website, research, resume, email: the step under way pulses. */
function Steps({ phase }: { phase: string | null }) {
  const at = PHASES.findIndex((p) => p.key === phase);
  return (
    <Panel className="p-4">
      <ol className="flex items-center gap-2">
        {PHASES.map((p, i) => (
          <li key={p.key} className="flex flex-1 items-center gap-2">
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border text-[11px] font-semibold transition-colors duration-500",
                i < at && "border-success bg-success text-white",
                i === at && "border-brand bg-brand-soft text-brand-ink animate-pulse",
                i > at && "text-muted-foreground",
              )}
            >
              {i < at ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className={cn("text-xs", i === at ? "font-medium" : "text-muted-foreground")}>{p.label}</span>
            {i < PHASES.length - 1 && (
              <span className={cn("h-px flex-1 transition-colors duration-500", i < at ? "bg-success" : "bg-border")} />
            )}
          </li>
        ))}
      </ol>
      <p className="text-muted-foreground mt-3 text-xs">{phaseLabel(phase)}…</p>
    </Panel>
  );
}

/** Who the contact is, fixable before preparing: a wrong name or a missing website sends a wrong email. */
function Who({
  contact,
  busy,
  onSave,
  action,
}: {
  contact: Contact;
  busy: boolean;
  onSave: (body: { first_name: string; company_name: string; website: string }) => void;
  action: React.ReactNode;
}) {
  const [first, setFirst] = useState(contact.first_name);
  const [company, setCompany] = useState(contact.company_name);
  const [website, setWebsite] = useState(contact.website);
  const dirty = first !== contact.first_name || company !== contact.company_name || website !== contact.website;
  const cells = Object.entries(contact.cells);
  return (
    <Panel>
      <PanelHead title="Contact" />
      <div className="space-y-3 p-3">
        <div className="grid gap-2 sm:grid-cols-3">
          <Labelled label={contact.is_role_address ? "First name (a shared inbox: greeted as the team)" : "First name"}>
            <Input value={first} disabled={contact.is_role_address} onChange={(e) => setFirst(e.target.value)} />
          </Labelled>
          <Labelled label="Company">
            <Input value={company} placeholder={contact.domain || "Company name"} onChange={(e) => setCompany(e.target.value)} />
          </Labelled>
          <Labelled label="Website">
            <Input
              value={website}
              placeholder={contact.domain ? `https://${contact.domain}` : "https://company.com"}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </Labelled>
        </div>
        {cells.length > 0 && (
          <dl className="text-muted-foreground grid gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
            {cells.map(([key, value]) => (
              <div key={key} className="flex min-w-0 gap-1.5">
                <dt className="shrink-0">{key}:</dt>
                <dd className="text-foreground truncate">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex justify-end gap-2">
          {dirty && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => onSave({ first_name: first, company_name: company, website })}
            >
              Save
            </Button>
          )}
          {!dirty && action}
        </div>
      </div>
    </Panel>
  );
}

function Draft({
  contact,
  busy,
  canSend,
  onSave,
  onSend,
  onHold,
  onRewrite,
}: {
  contact: Contact;
  busy: boolean;
  canSend: boolean;
  onSave: (draft: { subject: string; body: string }) => void;
  onSend: (draft: { subject: string; body: string } | null) => void;
  onHold: () => void;
  onRewrite: () => void;
}) {
  const [subject, setSubject] = useState(contact.subject);
  const [body, setBody] = useState(contact.body);
  const dirty = subject !== contact.subject || body !== contact.body;
  const locked = contact.status === "sent" || contact.status === "sending";
  const words = body.trim() ? body.trim().split(/\s+/).length : 0;

  return (
    <Panel>
      <PanelHead title="Email" count={`${words} words`}>
        {!locked && contact.status !== "queued" && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={onRewrite} title="Write it again">
            <RotateCcw />
            Rewrite
          </Button>
        )}
      </PanelHead>
      <div className="space-y-2 p-3">
        <Input
          aria-label="Subject"
          value={subject}
          readOnly={locked}
          onChange={(e) => setSubject(e.target.value)}
          className="font-medium"
        />
        <Textarea
          aria-label="Email"
          styleBar="off"
          value={body}
          readOnly={locked}
          onChange={(e) => setBody(e.target.value)}
          className="min-h-80 leading-relaxed"
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {contact.tailored_resume_id && (
            <span className="text-muted-foreground mr-auto flex items-center gap-1 text-xs">
              <FileText className="size-3.5" />
              Your resume fitted to {contact.company} goes attached as a PDF
            </span>
          )}
          {dirty && !locked && (
            <Button variant="outline" disabled={busy} onClick={() => onSave({ subject, body })}>
              Save
            </Button>
          )}
          {contact.status === "queued" ? (
            <Button variant="outline" disabled={busy} onClick={onHold}>
              <Undo2 />
              Hold back
            </Button>
          ) : (
            !locked && (
              <Button
                variant="brand"
                disabled={busy || !canSend || !subject.trim() || !body.trim()}
                title={canSend ? undefined : "Choose the mailbox this list sends from first"}
                onClick={() => onSend(dirty ? { subject, body } : null)}
                className="group"
              >
                <Send className="transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                Send
              </Button>
            )
          )}
        </div>
      </div>
    </Panel>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="space-y-1">
      <span className="text-muted-foreground block truncate text-xs">{label}</span>
      {children}
    </label>
  );
}
