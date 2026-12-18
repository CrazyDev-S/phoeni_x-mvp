"use client";

import { useQuery } from "@tanstack/react-query";
import { MailPlus, Puzzle, RefreshCw } from "lucide-react";
import { useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { PageHero } from "@/components/page-hero";
import { Mailboxes } from "@/components/shared/email/mailboxes";
import {
  useMailState,
  useMailboxChecks,
} from "@/components/shared/email/use-mail-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MAIL_KEY, mail } from "@/lib/mail";

/**
 * Email accounts, in both portals: registering each one, connecting it (its
 * webmail open in this browser, where the extension writes every email), and
 * testing it, with how each stands right now. What they sent stays where it was
 * sent from: a proposal, an Outreach list.
 */
export function EmailPage() {
  const { data: mailboxes, error } = useQuery({
    queryKey: MAIL_KEY,
    queryFn: mail.mailboxes,
    refetchInterval: 30_000,
  });
  const state = useMailState();
  const ready = state?.extension === "ready";
  const checks = useMailboxChecks(mailboxes ?? [], ready);
  const [adding, setAdding] = useState(false);

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!mailboxes) return <Skeleton className="h-96 w-full" />;

  const readyCount = mailboxes.filter(
    (m) => !m.problem && checks.data?.[m.id]?.state === "ready",
  ).length;
  const sentToday = mailboxes.reduce((n, m) => n + m.sent_today, 0);

  return (
    <div className="space-y-3">
      <PageHero
        title="Email accounts"
        stats={[
          { value: mailboxes.length, label: "Accounts" },
          ...(ready && mailboxes.length
            ? [{ value: readyCount, label: "Ready" }]
            : []),
          { value: sentToday, label: "Sent in 24h" },
        ]}
        actions={
          <>
            {ready && mailboxes.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={checks.isFetching}
                onClick={() => void checks.refetch()}
                title="Read every account's webmail tab: open, signed in as it, able to write"
              >
                <RefreshCw
                  className={checks.isFetching ? "animate-spin" : undefined}
                />
                Check all
              </Button>
            )}
            <Button size="sm" onClick={() => setAdding(true)}>
              <MailPlus />
              Register account
            </Button>
          </>
        }
      />

      {state && state.extension !== "ready" && (
        <p className="text-warning flex items-center gap-2 text-xs">
          <Puzzle className="size-3.5 shrink-0" />
          {state.extension === "absent"
            ? "Every email is written in your own webmail tab by the PhoeniX extension, and it isn't running in this browser: accounts can't be checked or tested, and emails wait for it."
            : "Sign in to the PhoeniX extension to check and test accounts: emails wait until then."}
        </p>
      )}

      <Mailboxes
        mailboxes={mailboxes}
        extension={state?.extension}
        checks={checks.data}
        checking={checks.isFetching}
        onCheck={() => void checks.refetch()}
        adding={adding || mailboxes.length === 0}
        onAdding={setAdding}
      />
    </div>
  );
}
