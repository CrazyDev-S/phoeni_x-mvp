"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type Mailbox, MAIL_KEY, type OpenAccount, mail } from "@/lib/mail";
import { cn } from "@/lib/utils";

/**
 * Registering an account open in a browser, or changing a registered one: the
 * sender's name (every email from it is signed with it) and how many emails it
 * may send in a day. The address and webmail are the ones its tab is signed in
 * to; only a page that doesn't say its address asks for it.
 */
export function MailboxEditor({
  target,
  onDone,
}: {
  target: { mailbox: Mailbox } | { account: OpenAccount };
  onDone: () => void;
}) {
  const client = useQueryClient();
  const editing = "mailbox" in target ? target.mailbox : null;
  const account = "account" in target ? target.account : null;
  const [name, setName] = useState(editing?.name ?? account?.name ?? "");
  const [email, setEmail] = useState(account?.email ?? "");
  const [limit, setLimit] = useState(editing?.daily_limit ?? 40);
  const save = useMutation({
    mutationFn: () =>
      editing
        ? mail.changeMailbox(editing.id, {
            name: name.trim(),
            daily_limit: limit,
          })
        : mail.addMailbox({
            name: name.trim(),
            provider: account!.provider,
            email: email.trim(),
            daily_limit: limit,
          }),
    onSuccess: (box) => {
      void client.invalidateQueries({ queryKey: MAIL_KEY });
      toast.success(
        editing ? `${box.email} saved` : `${box.email} registered`,
        editing
          ? undefined
          : { description: "Send it a test to make sure it can send." },
      );
      onDone();
    },
  });
  const asksEmail = account !== null && account.email === null;
  const ready =
    name.trim().length > 0 && (!asksEmail || /^\S+@\S+\.\S+$/.test(email));

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      {save.error && <ErrorAlert>{(save.error as Error).message}</ErrorAlert>}
      <div
        className={cn(
          "grid items-end gap-2",
          asksEmail
            ? "sm:grid-cols-[minmax(0,16rem)_minmax(0,18rem)_6rem_auto]"
            : "sm:grid-cols-[minmax(0,20rem)_6rem_auto]",
        )}
      >
        <FormField label="Sender's name">
          {(control) => (
            <Input
              {...control}
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="Jane Smith"
              title="Emails from this account are signed with it"
              autoFocus
            />
          )}
        </FormField>
        {asksEmail && (
          <FormField label="Its address">
            {(control) => (
              <Input
                {...control}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                title="The account this tab is signed in to: its page doesn't say"
              />
            )}
          </FormField>
        )}
        <FormField label="Per day">
          {(control) => (
            <Input
              {...control}
              type="number"
              min={1}
              max={500}
              value={limit}
              title="The most emails it sends in any 24 hours"
              onChange={(e) =>
                setLimit(
                  Math.min(500, Math.max(1, Number(e.target.value) || 40)),
                )
              }
            />
          )}
        </FormField>
        <div className="flex gap-1.5">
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
      </div>
    </form>
  );
}
