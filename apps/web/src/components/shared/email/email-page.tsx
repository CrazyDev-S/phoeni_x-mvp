"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { PageHero } from "@/components/page-hero";
import { CheckSchedule } from "@/components/shared/email/check-schedule";
import { Mailboxes } from "@/components/shared/email/mailboxes";
import { OpenAccounts } from "@/components/shared/email/open-accounts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MAIL_KEY, OPEN_KEY, mail, testing } from "@/lib/mail";

/**
 * Email accounts, in both portals. Every browser with the PhoeniX extension
 * says which Gmail and Outlook accounts it has open: those not registered are
 * offered to register, and each registered one shows how it stands in
 * whichever browser has it, with its test. This page shows the same in any
 * browser or the desktop app. What they sent stays where it was sent from: a
 * proposal, an Outreach list.
 */
export function EmailPage() {
  const client = useQueryClient();
  const { data: mailboxes, error } = useQuery({
    queryKey: MAIL_KEY,
    queryFn: mail.mailboxes,
    // Browsers report on the scheduled check; a test on its way is followed closely.
    refetchInterval: (query) =>
      query.state.data?.some(testing) ? 1_000 : 10_000,
  });
  const { data: open } = useQuery({
    queryKey: OPEN_KEY,
    queryFn: mail.available,
    refetchInterval: 10_000,
  });
  // Every browser with the extension online says at once, wherever this page is open.
  const { mutate: check, isPending: checking } = useMutation({
    mutationFn: mail.check,
    onSettled: () => client.invalidateQueries({ queryKey: MAIL_KEY }),
  });
  useEffect(() => check(), [check]);

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!mailboxes) return <Skeleton className="h-96 w-full" />;

  const readyCount = mailboxes.filter(
    (m) => !m.problem && m.seen?.state === "ready",
  ).length;
  const sentToday = mailboxes.reduce((n, m) => n + m.sent_today, 0);

  return (
    <div className="space-y-3">
      <PageHero
        title="Email accounts"
        stats={[
          { value: mailboxes.length, label: "Registered" },
          ...(mailboxes.length ? [{ value: readyCount, label: "Ready" }] : []),
          { value: sentToday, label: "Sent in 24h" },
        ]}
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={checking}
            onClick={() => check()}
            title="This browser's extension says now which accounts it has open. Other browsers say so at their next scheduled check."
          >
            <RefreshCw className={checking ? "animate-spin" : undefined} />
            Check now
          </Button>
        }
      />

      <CheckSchedule />
      <OpenAccounts accounts={open ?? []} />
      <Mailboxes mailboxes={mailboxes} />
    </div>
  );
}
