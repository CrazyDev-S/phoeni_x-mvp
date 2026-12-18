"use client";

import { useQuery } from "@tanstack/react-query";

import {
  type MailboxCheck,
  checkMailboxes,
  mailState,
} from "@/lib/extension-bridge";
import type { Mailbox } from "@/lib/mail";

/**
 * Whether the PhoeniX extension, which sends every email, runs in this browser,
 * and which webmail tabs it can send in. Undefined while it is asked.
 */
export function useMailState() {
  return useQuery({
    queryKey: ["extension", "mail"],
    queryFn: mailState,
    refetchInterval: 15_000,
    staleTime: 10_000,
  }).data;
}

/**
 * How each mailbox stands in this browser, as the extension reads its webmail
 * tab (open, signed in as it, able to write; it clicks nothing), by id. Null
 * when the extension can't say; undefined while it is asked.
 */
export function useMailboxChecks(mailboxes: Mailbox[], ready: boolean) {
  return useQuery({
    queryKey: [
      "extension",
      "mail-check",
      mailboxes.map((m) => `${m.id}:${m.email}`).join(","),
    ],
    queryFn: async (): Promise<Record<string, MailboxCheck> | null> => {
      const outcome = await checkMailboxes(
        mailboxes.map(({ id, provider, email }) => ({ id, provider, email })),
      );
      return outcome.kind === "done"
        ? Object.fromEntries(outcome.result.map((c) => [c.id, c]))
        : null;
    },
    enabled: ready && mailboxes.length > 0,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}
