"use client";

import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Puzzle } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { PageHero } from "@/components/page-hero";
import { Mailboxes } from "@/components/shared/email/mailboxes";
import { OutboxList } from "@/components/shared/email/outbox-list";
import { UpworkSend } from "@/components/shared/email/upwork-send";
import { useMailState } from "@/components/shared/email/use-mail-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MAIL_KEY, mail } from "@/lib/mail";
import type { PortalId } from "@/lib/portals";

type Tab = "upwork" | "outbox" | "mailboxes";
const TABS: Tab[] = ["upwork", "outbox", "mailboxes"];

/**
 * Email, in both portals: the mailboxes every email goes out from, sending to
 * the addresses found for Upwork postings' clients, and the one outbox that
 * Outreach's lists send through too.
 */
export function EmailPage({ portal }: { portal: PortalId }) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Email portal={portal} />
    </Suspense>
  );
}

function Email({ portal }: { portal: PortalId }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const asked = params.get("tab") as Tab | null;
  const tab: Tab =
    asked && TABS.includes(asked)
      ? asked
      : portal === "freelancing"
        ? "upwork"
        : "outbox";
  const go = (next: Tab) => {
    const search = new URLSearchParams(params.toString());
    search.set("tab", next);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };

  const { data, error } = useQuery({
    queryKey: MAIL_KEY,
    queryFn: mail.overview,
    // Quick while something goes out, so it reads Sent as soon as it has.
    refetchInterval: (q) =>
      q.state.data?.outbox.some(
        (e) => e.status === "queued" || e.status === "sending",
      )
        ? 4_000
        : 20_000,
  });
  const state = useMailState();

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!data) return <Skeleton className="h-96 w-full" />;

  const waiting = data.outbox.filter(
    (e) => e.status === "queued" || e.status === "sending",
  ).length;
  const failed = data.outbox.filter((e) => e.status === "failed").length;
  const sentToday = data.mailboxes.reduce((n, m) => n + m.sent_today, 0);
  const held = data.mailboxes.some((m) => m.problem);

  return (
    <div className="space-y-3">
      <PageHero
        title="Email"
        stats={[
          { value: waiting, label: "Waiting" },
          { value: sentToday, label: "Sent in 24h" },
          ...(failed ? [{ value: failed, label: "Failed" }] : []),
        ]}
        actions={
          <Tabs value={tab} onValueChange={(v) => go(v as Tab)}>
            <TabsList>
              <TabsTrigger value="upwork">Upwork clients</TabsTrigger>
              <TabsTrigger value="outbox">Outbox</TabsTrigger>
              <TabsTrigger value="mailboxes">
                {held && <CircleAlert className="text-warning" />}
                Mailboxes
              </TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />

      {state && state.extension !== "ready" && tab !== "mailboxes" && (
        <p className="text-warning flex items-center gap-2 text-xs">
          <Puzzle className="size-3.5 shrink-0" />
          {state.extension === "absent"
            ? "Emails go out through the PhoeniX extension, and it isn't running in this browser: they wait for it."
            : "Sign in to the PhoeniX extension so it can send: emails wait until then."}
        </p>
      )}

      {tab === "upwork" && (
        <UpworkSend
          mailboxes={data.mailboxes}
          onAddMailbox={() => go("mailboxes")}
        />
      )}
      {tab === "outbox" && (
        <OutboxList outbox={data.outbox} mailboxes={data.mailboxes} />
      )}
      {tab === "mailboxes" && <Mailboxes mailboxes={data.mailboxes} />}
    </div>
  );
}
