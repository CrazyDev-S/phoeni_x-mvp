"use client";

import { X } from "lucide-react";
import { useRef } from "react";

import type { Recipient } from "@/lib/mail";
import { cn } from "@/lib/utils";

/** Loose on purpose: the server checks each address properly. */
const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
export const isAddress = (text: string) => ADDRESS.test(text);

/** What was typed or pasted, an address a piece ("Jane <jane@acme.com>" too). */
export const addressesIn = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((part) => part.replace(/^<|>$/g, "").toLowerCase())
    .filter(Boolean);

/** A separator typed or pasted: what came before it is ready to be a chip. */
export const hasSeparator = (text: string) => /[\s,;]/.test(text);

/**
 * The To line the way a webmail compose has it: each address a chip and room
 * to type the next. Enter, a comma or a space makes what was typed a chip;
 * Backspace on an empty line takes the last chip off.
 */
export function ToField({
  id,
  to,
  entry,
  stuck,
  found,
  onEntry,
  onCommit,
  onRemove,
}: {
  id: string;
  to: string[];
  entry: string;
  /** What was typed is not an address: shown, never dropped. */
  stuck: boolean;
  found: Map<string, Recipient>;
  onEntry: (text: string) => void;
  onCommit: () => void;
  onRemove: (address: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      onClick={() => input.current?.focus()}
      className={cn(
        "border-input bg-card focus-within:border-ring focus-within:ring-ring/25 flex min-h-8 w-full min-w-0 cursor-text flex-wrap items-center gap-1 rounded-md border px-1 py-[3px] transition-colors focus-within:ring-2",
        stuck &&
          "border-destructive ring-destructive/20 focus-within:border-destructive focus-within:ring-destructive/20 ring-2",
      )}
    >
      {to.map((address) => {
        const r = found.get(address);
        return (
          <span
            key={address}
            title={
              r ? `${r.name ? `${r.name}, ` : ""}${r.role}` : "Typed by you"
            }
            className="bg-muted animate-in fade-in zoom-in-95 inline-flex h-6 max-w-full items-center gap-0.5 rounded pr-0.5 pl-1.5 text-xs font-medium"
          >
            <span className="truncate">{address}</span>
            <button
              type="button"
              aria-label={`Take ${address} off`}
              onClick={(e) => {
                e.stopPropagation();
                onRemove(address);
              }}
              className="text-muted-foreground hover:bg-foreground/10 hover:text-foreground rounded p-0.5 transition-colors"
            >
              <X className="size-3" />
            </button>
          </span>
        );
      })}
      <input
        ref={input}
        id={id}
        type="text"
        inputMode="email"
        autoComplete="off"
        spellCheck={false}
        value={entry}
        aria-invalid={stuck || undefined}
        placeholder={to.length ? "" : "Type an address"}
        onChange={(e) => onEntry(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && entry.trim()) {
            e.preventDefault();
            onCommit();
          } else if (e.key === "Backspace" && !entry && to.length) {
            onRemove(to[to.length - 1]!);
          }
        }}
        onBlur={() => entry.trim() && onCommit()}
        className="placeholder:text-muted-foreground h-6 min-w-40 flex-1 bg-transparent px-1 text-[13px] outline-none"
      />
    </div>
  );
}
