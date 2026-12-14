"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CircleAlert,
  CircleCheck,
  MailPlus,
  Pencil,
  Puzzle,
  Send,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
import { useExtension } from "@/components/remote/outreach/use-extension";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { testMailbox } from "@/lib/extension-bridge";
import {
  type Mailbox,
  type MailboxForm,
  OUTREACH_KEY,
  type Provider,
  WEBMAIL,
  outreach,
  providerFor,
  webmailLabel,
} from "@/lib/outreach";
import { cn } from "@/lib/utils";

const EMPTY: MailboxForm = { provider: "gmail", email: "", daily_limit: 40 };

/** Where outreach sends from: the user's own webmail, which the PhoeniX extension uses in this browser. */
export function MailboxDialog({
  mailboxes,
  open,
  onOpenChange,
}: {
  mailboxes: Mailbox[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [editing, setEditing] = useState<Mailbox | null>(null);
  const [adding, setAdding] = useState(mailboxes.length === 0);
  const extension = useExtension();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setEditing(null);
          setAdding(mailboxes.length === 0);
        }
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Mailboxes</DialogTitle>
        </DialogHeader>
        {extension && extension !== "ready" && (
          <p className="text-warning flex items-center gap-2 text-xs">
            <Puzzle className="size-3.5 shrink-0" />
            {extension === "absent"
              ? "Emails go out through the PhoeniX extension, and it isn't running in your browser."
              : "Sign in to the PhoeniX extension so it can send."}
          </p>
        )}
        {mailboxes.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {mailboxes.map((m) => (
              <MailboxRow
                key={m.id}
                mailbox={m}
                canTest={extension === "ready"}
                onEdit={() => setEditing(m)}
              />
            ))}
          </ul>
        )}
        {adding || editing ? (
          <MailboxEditor
            key={editing?.id ?? "new"}
            editing={editing}
            onDone={() => {
              setEditing(null);
              setAdding(false);
            }}
          />
        ) : (
          <Button
            variant="outline"
            className="justify-self-start"
            onClick={() => setAdding(true)}
          >
            <MailPlus />
            Add a mailbox
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Gmail's red, Outlook's blue: which webmail sends, at a glance. */
function WebmailMark({ provider }: { provider: Provider }) {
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

function MailboxRow({
  mailbox,
  canTest,
  onEdit,
}: {
  mailbox: Mailbox;
  canTest: boolean;
  onEdit: () => void;
}) {
  const client = useQueryClient();
  const refresh = () =>
    client.invalidateQueries({ queryKey: OUTREACH_KEY, exact: true });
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
  const remove = useMutation({
    mutationFn: () => outreach.removeMailbox(mailbox.id),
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
        <p
          className={cn(
            "truncate text-xs",
            ok ? "text-muted-foreground" : "text-warning",
          )}
        >
          {ok
            ? `${webmailLabel(mailbox.provider)} · ${mailbox.sent_today}/${mailbox.daily_limit} sent in 24h`
            : mailbox.problem}
        </p>
      </div>
      {canTest && (
        <Button
          size="xs"
          variant="ghost"
          disabled={test.isPending}
          onClick={() => test.mutate()}
          title="Send this mailbox a test email from your browser"
        >
          {test.isPending ? <Spinner /> : <Send />}
          {test.isPending ? "Sending…" : "Test"}
        </Button>
      )}
      <Button size="xs" variant="ghost" onClick={onEdit} aria-label="Edit">
        <Pencil />
      </Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={remove.isPending}
        onClick={() => remove.mutate()}
        aria-label="Remove"
        className="hover:text-destructive"
      >
        <Trash2 />
      </Button>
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
        ? outreach.changeMailbox(editing.id, form.daily_limit)
        : outreach.addMailbox(form),
    onSuccess: (box) => {
      void client.invalidateQueries({ queryKey: OUTREACH_KEY, exact: true });
      toast.success(`${box.email} ${editing ? "saved" : "added"}`);
      onDone();
    },
  });
  const ready = editing !== null || form.email.includes("@");

  return (
    <form
      className="space-y-3 rounded-lg border p-3"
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
