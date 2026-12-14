"use client";

import { Check, CircleDashed, Clock, MailCheck, Minus, Send, TriangleAlert } from "lucide-react";
import type { ComponentType } from "react";

import { Spinner } from "@/components/ui/spinner";
import { type ContactRow, type ContactStatus, phaseLabel } from "@/lib/outreach";
import { cn } from "@/lib/utils";

export const MARK: Record<ContactStatus, { Icon: ComponentType<{ className?: string }>; tone: string; label: string }> = {
  new: { Icon: CircleDashed, tone: "text-muted-foreground", label: "Not prepared" },
  preparing: { Icon: Spinner, tone: "text-brand-ink", label: "Preparing" },
  ready: { Icon: Check, tone: "text-success", label: "Ready to send" },
  failed: { Icon: TriangleAlert, tone: "text-destructive", label: "Needs a look" },
  queued: { Icon: Clock, tone: "text-brand-ink", label: "In the outbox" },
  sending: { Icon: Send, tone: "text-brand-ink", label: "Sending" },
  sent: { Icon: MailCheck, tone: "text-success", label: "Sent" },
  skipped: { Icon: Minus, tone: "text-muted-foreground", label: "Skipped" },
};

/** Two lines a contact: who, and where their email stands. */
export function ContactList({
  contacts,
  selected,
  onSelect,
}: {
  contacts: ContactRow[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ul className="divide-y">
      {contacts.map((c) => {
        const { Icon, tone, label } = MARK[c.status];
        const note = c.status === "preparing" ? phaseLabel(c.phase) : c.problem || label;
        return (
          <li key={c.id}>
            <button
              type="button"
              aria-current={c.id === selected}
              onClick={() => onSelect(c.id)}
              className={cn(
                "hover:bg-muted/60 focus-visible:ring-ring/40 relative flex h-11 w-full items-center gap-2.5 px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
                c.id === selected && "bg-brand-soft/60 hover:bg-brand-soft/60",
              )}
            >
              <Icon className={cn("size-4 shrink-0", tone)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{c.full_name || c.email}</span>
                <span className="text-muted-foreground block truncate text-xs">
                  {c.company || c.email.split("@")[1]}
                  <span aria-hidden> · </span>
                  <span className={c.status === "new" ? undefined : tone}>{note}</span>
                </span>
              </span>
              {c.status === "preparing" && (
                <span aria-hidden className="bg-brand/15 absolute inset-x-0 bottom-0 h-0.5">
                  <span
                    className="bg-brand block h-full transition-[width] duration-700 ease-out"
                    style={{ width: `${Math.max(6, c.percent)}%` }}
                  />
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
