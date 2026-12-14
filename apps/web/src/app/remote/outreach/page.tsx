"use client";

import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Mail, MailPlus, Upload } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { EmptyState } from "@/components/empty-state";
import { ErrorAlert } from "@/components/error-alert";
import { PageHero } from "@/components/page-hero";
import { Panel } from "@/components/panel";
import { ContactList } from "@/components/remote/outreach/contact-list";
import { ContactStage } from "@/components/remote/outreach/contact-stage";
import { ListBar } from "@/components/remote/outreach/list-bar";
import { MailboxDialog } from "@/components/remote/outreach/mailbox-dialog";
import { UploadDialog } from "@/components/remote/outreach/upload-dialog";
import { Button } from "@/components/ui/button";
import { Chip, ChipCount } from "@/components/ui/chip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ContactStatus,
  LIVE,
  OUTREACH_KEY,
  listKey,
  outreach,
} from "@/lib/outreach";

const FILTERS: {
  id: string;
  label: string;
  statuses: ContactStatus[] | null;
}[] = [
  { id: "all", label: "All", statuses: null },
  { id: "todo", label: "To prepare", statuses: ["new", "preparing"] },
  { id: "ready", label: "Ready", statuses: ["ready"] },
  { id: "outbox", label: "Outbox", statuses: ["queued", "sending"] },
  { id: "sent", label: "Sent", statuses: ["sent"] },
  { id: "attention", label: "Needs a look", statuses: ["failed"] },
  { id: "skipped", label: "Skipped", statuses: ["skipped"] },
];

export default function OutreachPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Outreach />
    </Suspense>
  );
}

function Outreach() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [filter, setFilter] = useState("all");
  const [uploading, setUploading] = useState(false);
  const [mailboxesOpen, setMailboxesOpen] = useState(false);

  const { data: overview, error } = useQuery({
    queryKey: OUTREACH_KEY,
    queryFn: outreach.overview,
    refetchInterval: 15_000,
  });
  const current =
    overview?.lists.find((l) => l.id === params.get("list")) ??
    overview?.lists[0];
  const { data: list } = useQuery({
    queryKey: listKey(current?.id ?? ""),
    queryFn: () => outreach.list(current!.id),
    enabled: Boolean(current),
    refetchInterval: (q) =>
      q.state.data?.is_preparing ||
      q.state.data?.contacts.some((c) => LIVE.includes(c.status))
        ? 2000
        : 15_000,
  });

  const go = (next: { list?: string; contact?: string | null }) => {
    const search = new URLSearchParams(params.toString());
    if (next.list) search.set("list", next.list);
    if (next.contact === null) search.delete("contact");
    else if (next.contact) search.set("contact", next.contact);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!overview) return <Skeleton className="h-96 w-full" />;

  const shown = FILTERS.find((f) => f.id === filter)!;
  const contacts = (list?.contacts ?? []).filter(
    (c) => !shown.statuses || shown.statuses.includes(c.status),
  );
  const selected =
    contacts.find((c) => c.id === params.get("contact")) ?? contacts[0] ?? null;
  const mailbox = overview.mailboxes.find((m) => m.id === list?.mailbox_id);
  const broken = overview.mailboxes.some((m) => m.problem);
  const count = (s: ContactStatus) => list?.counts[s] ?? 0;

  return (
    <div className="space-y-3">
      <PageHero
        title="Outreach"
        stats={
          list
            ? [
                { value: list.total, label: "Contacts" },
                { value: count("ready"), label: "Ready" },
                { value: count("queued") + count("sending"), label: "Outbox" },
                { value: count("sent"), label: "Sent" },
              ]
            : undefined
        }
        actions={
          <>
            {overview.lists.length > 1 && current && (
              <Select
                value={current.id}
                onValueChange={(id) => go({ list: id, contact: null })}
              >
                <SelectTrigger aria-label="Email list" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {overview.lists.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.name} · {l.total}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button variant="outline" onClick={() => setMailboxesOpen(true)}>
              {broken ? <CircleAlert className="text-warning" /> : <Mail />}
              Mailboxes
            </Button>
            <Button
              variant={overview.lists.length ? "outline" : "brand"}
              onClick={() => setUploading(true)}
            >
              <Upload />
              Upload list
            </Button>
          </>
        }
      />

      {!current ? (
        <Panel>
          <EmptyState
            icon={<Mail />}
            title="Upload an email list to start"
            action={
              <div className="flex gap-2">
                {overview.mailboxes.length === 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setMailboxesOpen(true)}
                  >
                    <MailPlus />
                    Add a mailbox
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="brand"
                  onClick={() => setUploading(true)}
                >
                  <Upload />
                  Upload list
                </Button>
              </div>
            }
          />
        </Panel>
      ) : !list ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <>
          <ListBar
            key={list.id}
            list={list}
            overview={overview}
            onDeleted={() => router.replace(pathname)}
            onConnect={() => setMailboxesOpen(true)}
          />
          <div className="grid items-start gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
            <Panel className="max-h-[calc(100svh-10.5rem)] overflow-y-auto">
              <div className="bg-card sticky top-0 z-10 flex flex-wrap gap-1 border-b p-2">
                {FILTERS.filter(
                  (f) => !f.statuses || f.statuses.some((s) => count(s) > 0),
                ).map((f) => (
                  <Chip
                    key={f.id}
                    size="sm"
                    active={f.id === filter}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label}
                    <ChipCount>
                      {f.statuses
                        ? f.statuses.reduce((n, s) => n + count(s), 0)
                        : list.total}
                    </ChipCount>
                  </Chip>
                ))}
              </div>
              {contacts.length ? (
                <ContactList
                  contacts={contacts}
                  selected={selected?.id ?? null}
                  onSelect={(id) => go({ contact: id })}
                />
              ) : (
                <p className="text-muted-foreground px-3 py-6 text-center text-xs">
                  Nothing here
                </p>
              )}
            </Panel>
            {selected ? (
              <ContactStage
                key={selected.id}
                listId={list.id}
                row={selected}
                canSend={Boolean(mailbox)}
              />
            ) : (
              <Panel>
                <EmptyState title="No contact picked" />
              </Panel>
            )}
          </div>
        </>
      )}

      <UploadDialog
        key={`upload-${uploading}`}
        overview={overview}
        open={uploading}
        onOpenChange={setUploading}
        onUploaded={(id) => {
          setFilter("all");
          go({ list: id, contact: null });
        }}
      />
      <MailboxDialog
        mailboxes={overview.mailboxes}
        open={mailboxesOpen}
        onOpenChange={setMailboxesOpen}
      />
    </div>
  );
}
