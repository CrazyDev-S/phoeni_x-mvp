"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CircleAlert,
  CircleCheck,
  MailPlus,
  Pencil,
  Puzzle,
  RotateCw,
  Send,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDelete } from "@/components/confirm-delete";
import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
import { Panel, PanelHead } from "@/components/panel";
import { useMailState } from "@/components/shared/email/use-mail-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { type MailTab, testMailbox } from "@/lib/extension-bridge";
import {
  type Mailbox,
  type MailboxForm,
  MAIL_KEY,
  type Provider,
  WEBMAIL,
  hasTab,
  mail,
  providerFor,
  webmailApp,
  webmailLabel,
} from "@/lib/mail";
import { cn } from "@/lib/utils";

const EMPTY: MailboxForm = { provider: "gmail", email: "", daily_limit: 40 };

/**
 * Where every email goes out from: the user's own webmail, which the PhoeniX
 * extension writes and sends in, in their tab, as they would by hand.
 */
export function Mailboxes({ mailboxes }: { mailboxes: Mailbox[] }) {
  const [editing, setEditing] = useState<Mailbox | null>(null);
  const [adding, setAdding] = useState(mailboxes.length === 0);
  const state = useMailState();

  return (
    <Panel>
      <PanelHead title="Mailboxes" count={mailboxes.length || undefined}>
        {!adding && !editing && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <MailPlus />
            Add a mailbox
          </Button>
        )}
      </PanelHead>
      {state && state.extension !== "ready" && (
        <p className="text-warning flex items-center gap-2 border-b px-3 py-2 text-xs">
          <Puzzle className="size-3.5 shrink-0" />
          {state.extension === "absent"
            ? "Emails go out through the PhoeniX extension, and it isn't running in this browser."
            : "Sign in to the PhoeniX extension so it can send."}
        </p>
      )}
      {mailboxes.length > 0 && (
        <ul className="divide-y">
          {mailboxes.map((m) => (
            <MailboxRow
              key={m.id}
              mailbox={m}
              tabs={state?.extension === "ready" ? state.tabs : null}
              onEdit={() => setEditing(m)}
            />
          ))}
        </ul>
      )}
      {(adding || editing) && (
        <div className={cn("p-3", mailboxes.length > 0 && "border-t")}>
          <MailboxEditor
            key={editing?.id ?? "new"}
            editing={editing}
            onDone={() => {
              setEditing(null);
              setAdding(false);
            }}
          />
        </div>
      )}
    </Panel>
  );
}

/** Gmail's red, Outlook's blue: which webmail sends, at a glance. */
export function WebmailMark({ provider }: { provider: Provider }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-md text-[11px] font-bold text-white",
        provider === "gmail" ? "bg-[#ea4335]" : "bg-[#0a64c8]",
      )}
    >
      {provider === "gmail" ? "G" : "O"}
    </span>
  );
}

/** Whether the mailbox can send right now: its tab is open in this browser, or it waits for one. */
export function TabNote({
  mailbox,
  tabs,
  className,
}: {
  mailbox: Mailbox;
  tabs: MailTab[] | null;
  className?: string;
}) {
  if (!tabs) return null;
  const app = webmailApp(mailbox.provider);
  return hasTab(mailbox, tabs) ? (
    <span
      className={cn("text-success inline-flex items-center gap-1", className)}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {app} open here
    </span>
  ) : (
    <span
      className={cn("text-warning inline-flex items-center gap-1", className)}
      title={`Emails are written and sent in your own ${app} tab. They wait until one is open.`}
    >
      <span
        className="size-1.5 rounded-full border border-current"
        aria-hidden
      />
      Open {app}
      {mailbox.provider === "gmail" ? ` as ${mailbox.email}` : ""} to send
    </span>
  );
}

function MailboxRow({
  mailbox,
  tabs,
  onEdit,
}: {
  mailbox: Mailbox;
  tabs: MailTab[] | null;
  onEdit: () => void;
}) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: MAIL_KEY });
  const test = useMutation({
    mutationFn: () => testMailbox(mailbox),
    onSuccess: (outcome) => {
      void refresh();
      if (outcome.kind === "absent")
        toast.error("The PhoeniX extension isn't running in your browser.");
      else if (outcome.kind === "failed")
        toast.error("The extension didn't finish the test.");
      else if (outcome.result.sent)
        toast.success(`Test email sent to ${mailbox.email}`);
      else toast.error(outcome.result.problem);
    },
  });
  const resume = useMutation({
    mutationFn: () => mail.resumeMailbox(mailbox.id),
    onSuccess: refresh,
  });
  const ok = !mailbox.problem;
  return (
    <li className="flex items-center gap-2.5 px-3 py-2">
      <WebmailMark provider={mailbox.provider} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-[13px] font-medium">
          {mailbox.email}
          {ok ? (
            mailbox.verified_at && (
              <CircleCheck className="text-success size-3.5 shrink-0" />
            )
          ) : (
            <CircleAlert className="text-warning size-3.5 shrink-0" />
          )}
        </p>
        {ok ? (
          <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
            <span>{webmailLabel(mailbox.provider)}</span>
            <span className="tabular-nums">
              {mailbox.sent_today}/{mailbox.daily_limit} sent in 24h
            </span>
            <TabNote mailbox={mailbox} tabs={tabs} />
          </p>
        ) : (
          <p className="text-warning truncate text-xs" title={mailbox.problem}>
            {mailbox.problem}
          </p>
        )}
      </div>
      {!ok && (
        <Button
          size="xs"
          variant="outline"
          disabled={resume.isPending}
          onClick={() => resume.mutate()}
          title="Fixed it (signed in again, say): send its emails again"
        >
          <RotateCw />
          Try again
        </Button>
      )}
      {tabs && (
        <Button
          size="xs"
          variant="ghost"
          disabled={test.isPending}
          onClick={() => test.mutate()}
          title="Send this mailbox a test email, written in its own tab"
        >
          {test.isPending ? <Spinner /> : <Send />}
          {test.isPending ? "Sending…" : "Test"}
        </Button>
      )}
      <Button size="xs" variant="ghost" onClick={onEdit} aria-label="Edit">
        <Pencil />
      </Button>
      <ConfirmDelete
        label={mailbox.email}
        description="Emails still waiting to go from it are marked failed, to send again from another mailbox. Sent ones stay in the outbox."
        onDelete={() => mail.removeMailbox(mailbox.id)}
        onDeleted={() => void refresh()}
        trigger={
          <Button
            size="xs"
            variant="ghost"
            aria-label="Remove"
            className="hover:text-destructive"
          >
            <Trash2 />
          </Button>
        }
      />
    </li>
  );
}

function MailboxEditor({
  editing,
  onDone,
}: {
  editing: Mailbox | null;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const [form, setForm] = useState<MailboxForm>(() =>
    editing
      ? {
          provider: editing.provider,
          email: editing.email,
          daily_limit: editing.daily_limit,
        }
      : EMPTY,
  );
  const set = <K extends keyof MailboxForm>(key: K, value: MailboxForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () =>
      editing
        ? mail.changeMailbox(editing.id, form.daily_limit)
        : mail.addMailbox(form),
    onSuccess: (box) => {
      void client.invalidateQueries({ queryKey: MAIL_KEY });
      toast.success(`${box.email} ${editing ? "saved" : "added"}`);
      onDone();
    },
  });
  const ready = editing !== null || form.email.includes("@");

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <p className="text-[13px] font-semibold">
        {editing ? `Edit ${editing.email}` : "Add a mailbox"}
      </p>
      {save.error && <ErrorAlert>{(save.error as Error).message}</ErrorAlert>}
      <div
        className={cn("grid gap-3", !editing && "sm:grid-cols-[1fr_1fr_9rem]")}
      >
        {!editing && (
          <>
            <FormField label="Email address">
              {(control) => (
                <Input
                  {...control}
                  type="email"
                  value={form.email}
                  onChange={(e) => {
                    const email = e.target.value;
                    const guess = providerFor(email);
                    setForm((f) => ({
                      ...f,
                      email,
                      provider: guess ?? f.provider,
                    }));
                  }}
                  placeholder="you@company.com"
                  autoFocus
                />
              )}
            </FormField>
            <FormField label="Webmail">
              {(control) => (
                <Select
                  value={form.provider}
                  onValueChange={(v) => set("provider", v as Provider)}
                >
                  <SelectTrigger {...control} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WEBMAIL.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        {w.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
          </>
        )}
        <FormField label="Most emails in 24 hours">
          {(control) => (
            <Input
              {...control}
              type="number"
              min={1}
              max={500}
              value={form.daily_limit}
              onChange={(e) =>
                set(
                  "daily_limit",
                  Math.min(500, Math.max(1, Number(e.target.value) || 40)),
                )
              }
              className={editing ? "w-36" : undefined}
            />
          )}
        </FormField>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="brand"
          disabled={!ready || save.isPending}
        >
          {save.isPending && <Spinner />}
          {editing ? "Save" : "Add mailbox"}
        </Button>
      </div>
    </form>
  );
}
