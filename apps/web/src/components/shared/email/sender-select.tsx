"use client";

import type { ComponentProps } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Mailbox } from "@/lib/mail";

/** Which email account an email goes from, and so whose name signs it. */
export function SenderSelect({
  mailboxes,
  value,
  onChange,
  ...trigger
}: {
  mailboxes: Mailbox[];
  value: string | null;
  onChange: (mailbox: Mailbox) => void;
} & Omit<ComponentProps<typeof SelectTrigger>, "onChange" | "value">) {
  return (
    <Select
      value={value ?? ""}
      onValueChange={(id) => {
        const box = mailboxes.find((m) => m.id === id);
        if (box) onChange(box);
      }}
    >
      <SelectTrigger className="w-full" {...trigger}>
        <SelectValue placeholder="Pick an email account" />
      </SelectTrigger>
      <SelectContent>
        {mailboxes.map((m) => (
          <SelectItem key={m.id} value={m.id}>
            <span className="truncate">
              {m.name || "No name yet"}
              <span className="text-muted-foreground"> · {m.email}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const PICKED = "phoenix:mail-sender";

/** The account last picked to send from, kept in this browser, else the only one. */
export function defaultSender(mailboxes: Mailbox[]): Mailbox | null {
  const picked =
    typeof window === "undefined" ? null : localStorage.getItem(PICKED);
  return (
    mailboxes.find((m) => m.id === picked) ??
    (mailboxes.length === 1 ? mailboxes[0]! : null)
  );
}

export function rememberSender(mailbox: Mailbox) {
  localStorage.setItem(PICKED, mailbox.id);
}
