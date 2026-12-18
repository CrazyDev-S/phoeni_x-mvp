"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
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
import {
  type Mailbox,
  type MailboxForm,
  MAIL_KEY,
  type Provider,
  WEBMAIL,
  mail,
  providerFor,
} from "@/lib/mail";
import { cn } from "@/lib/utils";

const EMPTY: MailboxForm = {
  name: "",
  provider: "gmail",
  email: "",
  daily_limit: 40,
};

/**
 * Registering a mailbox, or changing one: the sender's name (every email from
 * it is signed with it), its address and webmail, and how many emails it may
 * send in a day. The address and webmail stay as registered.
 */
export function MailboxEditor({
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
          name: editing.name,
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
        ? mail.changeMailbox(editing.id, {
            name: form.name.trim(),
            daily_limit: form.daily_limit,
          })
        : mail.addMailbox({ ...form, name: form.name.trim() }),
    onSuccess: (box) => {
      void client.invalidateQueries({ queryKey: MAIL_KEY });
      toast.success(
        editing ? `${box.email} saved` : `${box.email} registered`,
        editing
          ? undefined
          : {
              description: `Next, open ${box.provider === "gmail" ? "Gmail" : "Outlook"} as ${box.email} in this browser and send a test.`,
            },
      );
      onDone();
    },
  });
  const ready =
    form.name.trim().length > 0 &&
    (editing !== null || form.email.includes("@"));

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <p className="text-[13px] font-semibold">
        {editing ? `Edit ${editing.email}` : "Register an email account"}
      </p>
      {save.error && <ErrorAlert>{(save.error as Error).message}</ErrorAlert>}
      <div
        className={cn(
          "grid gap-3",
          editing
            ? "sm:grid-cols-[minmax(0,1fr)_10rem]"
            : "sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_10rem]",
        )}
      >
        <FormField
          label="Sender's name"
          hint="Emails from this account are signed with it"
        >
          {(control) => (
            <Input
              {...control}
              value={form.name}
              maxLength={120}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Jane Smith"
              autoFocus
            />
          )}
        </FormField>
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
        <FormField label="Daily limit">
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
          {editing ? "Save" : "Register"}
        </Button>
      </div>
    </form>
  );
}
