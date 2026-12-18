"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Mail,
  MailPlus,
  PenLine,
  Send,
  UserSearch,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty-state";
import { ErrorAlert } from "@/components/error-alert";
import { NewProposalDialog } from "@/components/freelancing/new-proposal-dialog";
import { Panel } from "@/components/panel";
import { TabNote } from "@/components/shared/email/mailboxes";
import {
  ToField,
  addressesIn,
  hasSeparator,
  isAddress,
} from "@/components/shared/email/to-field";
import { useMailState } from "@/components/shared/email/use-mail-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Chip, ChipCount } from "@/components/ui/chip";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { timeAgo } from "@/lib/freelancing";
import {
  type Mailbox,
  MAIL_KEY,
  type Recipient,
  type RecipientStatus,
  UPWORK_MAIL_KEY,
  type UpworkClient,
  mail,
} from "@/lib/mail";
import { proposalPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

const STATUS: Record<
  RecipientStatus,
  { label: string; tone: string; why: string }
> = {
  verified: {
    label: "Verified",
    tone: "text-success bg-success/10",
    why: "Checked as theirs",
  },
  likely: {
    label: "Likely",
    tone: "text-warning bg-warning/10",
    why: "The company's address pattern, not checked",
  },
  seen: {
    label: "Published",
    tone: "text-foreground bg-muted",
    why: "A page showed it",
  },
  unconfirmed: {
    label: "Unconfirmed",
    tone: "text-muted-foreground bg-muted",
    why: "No page we could open showed it",
  },
};

/** The server's cap on one send. */
const MOST = 25;

/** Never emailed: the ones still to reach. */
const fresh = (r: Recipient) => !r.last;
const waiting = (r: Recipient) =>
  r.last?.status === "queued" || r.last?.status === "sending";

/**
 * Email a posting's client the way you would by hand: pick the mailbox it goes
 * from, type the address or tick one the client finder and the email finder
 * found on Upwork, and each address gets its own email.
 */
export function UpworkSend({
  mailboxes,
  onAddMailbox,
}: {
  mailboxes: Mailbox[];
  onAddMailbox: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [filter, setFilter] = useState<"todo" | "all">("todo");
  // The sender is the user's own pick, kept from client to client; a lone mailbox needs none.
  const [chosen, setChosen] = useState("");
  const mailboxId = mailboxes.some((m) => m.id === chosen)
    ? chosen
    : mailboxes.length === 1
      ? mailboxes[0]!.id
      : "";
  const { data: clients, error } = useQuery({
    queryKey: UPWORK_MAIL_KEY,
    queryFn: mail.upwork,
    refetchInterval: 20_000,
  });
  const asked = params.get("job");
  // A posting with no address found yet still opens: the user types the address.
  const unlisted =
    asked !== null &&
    clients !== undefined &&
    !clients.some((c) => c.job_id === asked);
  const one = useQuery({
    queryKey: [...UPWORK_MAIL_KEY, asked],
    queryFn: () => mail.upworkClient(asked!),
    enabled: unlisted,
  });

  if (error) return <ErrorAlert>{(error as Error).message}</ErrorAlert>;
  if (!clients) return <Skeleton className="h-96 w-full" />;
  if (!clients.length && asked === null) {
    return (
      <Panel>
        <EmptyState
          icon={<UserSearch />}
          title="No client addresses found yet"
          description="Find the client on an Upwork posting (the PhoeniX card on the job's page, or Find client in the job list), and the addresses it finds show up here to email."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/freelancing/jobs">Open the job list</Link>
            </Button>
          }
        />
      </Panel>
    );
  }

  const todo = clients.filter((c) => c.recipients.some(fresh));
  const shown = filter === "todo" ? todo : clients;
  const selected = unlisted
    ? one.data
    : (clients.find((c) => c.job_id === asked) ?? shown[0] ?? clients[0]);
  const pick = (jobId: string) => {
    const search = new URLSearchParams(params.toString());
    search.set("job", jobId);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };

  return (
    <div className="grid items-start gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <Panel className="max-h-[calc(100svh-8rem)] overflow-y-auto">
        <div className="bg-card sticky top-0 z-10 flex gap-1 border-b p-2">
          <Chip
            size="sm"
            active={filter === "todo"}
            onClick={() => setFilter("todo")}
          >
            Not emailed
            <ChipCount>{todo.length}</ChipCount>
          </Chip>
          <Chip
            size="sm"
            active={filter === "all"}
            onClick={() => setFilter("all")}
          >
            All
            <ChipCount>{clients.length}</ChipCount>
          </Chip>
        </div>
        {shown.length ? (
          <ul className="divide-y">
            {shown.map((c) => (
              <ClientRow
                key={c.job_id}
                client={c}
                active={c.job_id === selected?.job_id}
                onPick={() => pick(c.job_id)}
              />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground px-3 py-6 text-center text-xs">
            {clients.length
              ? "Every client here has been emailed"
              : "No client addresses found yet"}
          </p>
        )}
      </Panel>
      {one.error ? (
        <ErrorAlert>{(one.error as Error).message}</ErrorAlert>
      ) : selected ? (
        <Composer
          key={selected.job_id}
          client={selected}
          mailboxes={mailboxes}
          mailboxId={mailboxId}
          onMailbox={setChosen}
          onAddMailbox={onAddMailbox}
        />
      ) : (
        <Skeleton className="h-96 w-full" />
      )}
    </div>
  );
}

function ClientRow({
  client,
  active,
  onPick,
}: {
  client: UpworkClient;
  active: boolean;
  onPick: () => void;
}) {
  const reached = client.recipients.filter(
    (r) => r.last?.status === "sent",
  ).length;
  const queued = client.recipients.filter(waiting).length;
  const who = client.company || client.person || "Client";
  return (
    <li>
      <button
        type="button"
        aria-current={active}
        onClick={onPick}
        className={cn(
          "hover:bg-muted/60 focus-visible:ring-ring/40 flex w-full items-center gap-2.5 px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
          active && "bg-brand-soft/60 hover:bg-brand-soft/60",
        )}
      >
        <span className="min-w-0 flex-1">
          <span
            className="block truncate text-[13px] font-medium"
            title={client.title}
          >
            {client.title}
          </span>
          <span className="text-muted-foreground block truncate text-xs">
            {who}
            <span aria-hidden> · </span>
            {client.recipients.length} address
            {client.recipients.length === 1 ? "" : "es"}
            {client.draft && (
              <>
                <span aria-hidden> · </span>
                draft ready
              </>
            )}
          </span>
        </span>
        {queued > 0 ? (
          <span className="text-brand-ink shrink-0 text-[11px] font-medium">
            {queued} in outbox
          </span>
        ) : (
          reached > 0 && (
            <span className="text-success shrink-0 text-[11px] font-medium">
              {reached} sent
            </span>
          )
        )}
      </button>
    </li>
  );
}

function Composer({
  client,
  mailboxes,
  mailboxId,
  onMailbox,
  onAddMailbox,
}: {
  client: UpworkClient;
  mailboxes: Mailbox[];
  mailboxId: string;
  onMailbox: (id: string) => void;
  onAddMailbox: () => void;
}) {
  const queryClient = useQueryClient();
  const state = useMailState();
  const found = new Map(client.recipients.map((r) => [r.address, r]));
  // The sure ones not emailed yet start on the To line; the rest are the user's call.
  const [to, setTo] = useState<string[]>(() =>
    client.recipients
      .filter(
        (r) => fresh(r) && (r.status === "verified" || r.status === "seen"),
      )
      .map((r) => r.address),
  );
  const [entry, setEntry] = useState("");
  const [stuck, setStuck] = useState(false);
  const [subject, setSubject] = useState(client.draft?.subject ?? "");
  const [body, setBody] = useState(client.draft?.body ?? "");
  const [drafting, setDrafting] = useState(false);

  const add = (addresses: string[]) =>
    setTo((now) => [...new Set([...now, ...addresses])]);
  const remove = (address: string) =>
    setTo((now) => now.filter((a) => a !== address));
  /** What was typed becomes chips; what isn't an address stays, marked. */
  const commit = (text = entry) => {
    const parts = addressesIn(text);
    add(parts.filter(isAddress));
    const left = parts.filter((p) => !isAddress(p));
    setEntry(left.join(" "));
    setStuck(left.length > 0);
  };
  const typing = addressesIn(entry);
  // An address still being typed goes too, as long as it is whole.
  const going = [...new Set([...to, ...typing.filter(isAddress)])];
  const unfinished = typing.some((p) => !isAddress(p));
  const mailbox = mailboxes.find((m) => m.id === mailboxId);
  const webmail = mailbox?.provider === "gmail" ? "Gmail" : "Outlook";

  const send = useMutation({
    mutationFn: () =>
      mail.send({
        mailbox_id: mailboxId,
        job_id: client.job_id,
        subject: subject.trim(),
        body: body.trim(),
        recipients: going.map((address) => ({
          address,
          name: found.get(address)?.name ?? "",
        })),
      }),
    onSuccess: ({ queued, skipped }) => {
      void queryClient.invalidateQueries({ queryKey: MAIL_KEY });
      setTo([]);
      setEntry("");
      const n = queued.length;
      const left = skipped.length
        ? `${skipped.join(", ")} already had one waiting.`
        : undefined;
      if (!n) {
        toast.info("Nothing new went in the outbox", { description: left });
        return;
      }
      toast.success(
        n === 1
          ? `Email to ${queued[0]!.to_email} is in the outbox`
          : `${n} emails are in the outbox`,
        {
          description:
            left ??
            `Each goes out on its own, written and sent in your ${webmail} tab.`,
        },
      );
    },
  });

  const why = !mailbox
    ? mailboxes.length
      ? "Pick the mailbox it goes from"
      : "Add a mailbox to send from"
    : unfinished
      ? "Finish or fix the address you typed"
      : !going.length
        ? "Type or tick who it goes to"
        : going.length > MOST
          ? `${MOST} addresses at most in one go`
          : !subject.trim() || !body.trim()
            ? "Write the subject and the email"
            : undefined;

  return (
    <Panel className="flex flex-col">
      <div className="flex items-start gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <Link
            href={`/freelancing/jobs?job=${client.job_id}`}
            className="block truncate text-[13px] font-semibold hover:underline"
            title={client.title}
          >
            {client.title}
          </Link>
          <p className="text-muted-foreground truncate text-xs">
            {[client.company, client.person].filter(Boolean).join(" · ") ||
              "Client"}
            {client.found_at && ` · found ${timeAgo(client.found_at)}`}
          </p>
        </div>
        <Button
          asChild
          size="xs"
          variant="ghost"
          title="The posting in the job list"
        >
          <Link href={`/freelancing/jobs?job=${client.job_id}`}>
            Posting
            <ArrowUpRight />
          </Link>
        </Button>
      </div>

      <div className="space-y-2 border-b px-3 py-2">
        <Line label="From" htmlFor="mail-from">
          {mailboxes.length ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Select value={mailboxId} onValueChange={onMailbox}>
                <SelectTrigger
                  id="mail-from"
                  className={cn(
                    "w-auto min-w-56",
                    mailbox?.problem && "border-warning text-warning",
                  )}
                  title={mailbox?.problem || undefined}
                >
                  <SelectValue placeholder="Pick the mailbox it goes from" />
                </SelectTrigger>
                <SelectContent>
                  {mailboxes.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {mailbox &&
                (mailbox.problem ? (
                  <span
                    className="text-warning max-w-80 truncate text-xs"
                    title={mailbox.problem}
                  >
                    {mailbox.problem}
                  </span>
                ) : (
                  <TabNote
                    mailbox={mailbox}
                    tabs={state?.extension === "ready" ? state.tabs : null}
                    className="text-xs"
                  />
                ))}
            </div>
          ) : (
            <Button size="sm" variant="outline" onClick={onAddMailbox}>
              <MailPlus />
              Add a mailbox
            </Button>
          )}
        </Line>
        <Line label="To" htmlFor="mail-to">
          <div className="min-w-0 flex-1 space-y-1">
            <ToField
              id="mail-to"
              to={to}
              entry={entry}
              stuck={stuck}
              found={found}
              onEntry={(text) => {
                if (hasSeparator(text)) commit(text);
                else {
                  setEntry(text);
                  setStuck(false);
                }
              }}
              onCommit={() => commit()}
              onRemove={remove}
            />
            {stuck && (
              <p className="text-destructive text-xs">
                &ldquo;{entry}&rdquo; is not an email address
              </p>
            )}
          </div>
        </Line>
      </div>

      {client.recipients.length ? (
        <fieldset className="border-b px-3 py-2">
          <legend className="text-muted-foreground float-left mb-1 w-full text-[11px] font-semibold uppercase">
            Found on Upwork
            <span className="ml-1.5 font-normal normal-case">
              tick to put on the To line
            </span>
          </legend>
          <ul className="clear-both space-y-0.5">
            {client.recipients.map((r, index) => (
              <RecipientRow
                key={r.address}
                recipient={r}
                index={index}
                picked={to.includes(r.address)}
                onPick={(on) => (on ? add([r.address]) : remove(r.address))}
              />
            ))}
          </ul>
        </fieldset>
      ) : (
        <p className="text-muted-foreground flex items-center gap-1.5 border-b px-3 py-2 text-xs">
          <UserSearch className="size-3.5 shrink-0" />
          No address found for this client yet: type it above, or
          <Link
            href={`/freelancing/jobs?job=${client.job_id}`}
            className="text-foreground underline-offset-2 hover:underline"
          >
            find the client from the posting
          </Link>
        </p>
      )}

      <div className="space-y-2 px-3 py-2">
        <Line label="Subject" htmlFor="mail-subject">
          <Input
            id="mail-subject"
            value={subject}
            maxLength={200}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="A short subject line"
          />
        </Line>
        <Textarea
          aria-label="The email"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="The email. Unicode bold and lists go out as they look here."
          className="min-h-60"
        />
        {client.draft ? (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <PenLine className="size-3" />
            From your email draft for this posting.
            <Link
              href={proposalPath(client.draft.proposal_id)}
              className="text-foreground hover:underline"
            >
              Open the writer
            </Link>
          </p>
        ) : (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <PenLine className="size-3" />
            No email drafted for this posting yet.
            <Button
              size="xs"
              variant="outline"
              onClick={() => setDrafting(true)}
            >
              <Mail />
              Draft email
            </Button>
          </p>
        )}
        {send.error && <ErrorAlert>{(send.error as Error).message}</ErrorAlert>}
      </div>

      <div className="bg-muted/30 mt-auto flex items-center gap-2 border-t px-3 py-2">
        <span className="text-muted-foreground truncate text-xs">
          {going.length
            ? `${going.length} email${going.length === 1 ? "" : "s"}, each on its own, from your ${mailbox ? webmail : "webmail"} tab`
            : "No one on the To line yet"}
        </span>
        <Button
          variant="brand"
          className="group ml-auto"
          disabled={Boolean(why) || send.isPending}
          title={why}
          onClick={() => send.mutate()}
        >
          {send.isPending ? (
            <Spinner />
          ) : (
            <Send className="transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          )}
          Send{going.length > 1 ? ` to ${going.length}` : ""}
        </Button>
      </div>

      <NewProposalDialog
        open={drafting}
        jobId={client.job_id}
        kind="email"
        onClose={() => setDrafting(false)}
      />
    </Panel>
  );
}

/** A compose line: its label on the left, the field filling the rest. */
function Line({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2">
      <label
        htmlFor={htmlFor}
        className="text-muted-foreground w-14 shrink-0 pt-2 text-xs"
      >
        {label}
      </label>
      {children}
    </div>
  );
}

function RecipientRow({
  recipient: r,
  index,
  picked,
  onPick,
}: {
  recipient: Recipient;
  index: number;
  picked: boolean;
  onPick: (on: boolean) => void;
}) {
  const status = STATUS[r.status];
  const busy = waiting(r);
  const id = `to-${r.address}`;
  return (
    <li
      className="animate-in fade-in slide-in-from-left-1 fill-mode-both"
      style={{ animationDelay: `${index * 35}ms` }}
    >
      <label
        htmlFor={id}
        className={cn(
          "hover:bg-muted/60 flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-1.5 transition-colors",
          picked && !busy && "bg-brand-soft/40 hover:bg-brand-soft/60",
          busy && "cursor-default opacity-70",
        )}
      >
        <Checkbox
          id={id}
          checked={picked && !busy}
          disabled={busy}
          onCheckedChange={(on) => onPick(on === true)}
        />
        <span className="min-w-0 flex-1 truncate text-[13px]">
          <span className="font-medium">{r.address}</span>
          <span className="text-muted-foreground">
            {" "}
            · {r.name ? `${r.name}, ` : ""}
            {r.role}
          </span>
        </span>
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium",
            status.tone,
          )}
          title={`${status.why}${r.source ? ` · ${r.source}` : ""}`}
        >
          {status.label}
        </span>
        <LastNote recipient={r} />
      </label>
    </li>
  );
}

/** What this user last did with the address, from any posting or list. */
function LastNote({ recipient: r }: { recipient: Recipient }) {
  if (!r.last) return <span className="w-20 shrink-0" />;
  const { status, at } = r.last;
  const [label, tone] =
    status === "sent"
      ? [`Sent ${timeAgo(at)}`, "text-success"]
      : status === "failed"
        ? ["Failed", "text-destructive"]
        : ["In outbox", "text-brand-ink"];
  return (
    <span
      className={cn(
        "w-20 shrink-0 truncate text-right text-[11px] font-medium",
        tone,
      )}
    >
      {label}
    </span>
  );
}
