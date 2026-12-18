"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSignature, Mail, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
import {
  SenderSelect,
  defaultSender,
  rememberSender,
} from "@/components/shared/email/sender-select";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { request } from "@/lib/api";
import {
  invalidateFreelancing,
  type FreelancerProfile,
  type JobCard,
  type PortfolioLink,
  type ProposalKind,
} from "@/lib/freelancing";
import { MAIL_KEY, mail } from "@/lib/mail";
import { proposalPath } from "@/lib/routes";

const NO_PROFILE = "__none";

const LEAD_WITH: Record<ProposalKind, string> = {
  proposal: "The Stripe Connect payouts I built for a marketplace — https://…",
  email: "To Irene, irene@acme.com. Lead with the AI pipelines I built at my last company",
};

/**
 * Start a draft: a cover letter or an email, for a focused posting, written as
 * a profile or as no one in particular (the default), led by an optional note.
 *
 * The writer runs in the background; the dialog hands off to the proposal
 * page, whose writer panel follows the run and shows draft 1.1 when it lands.
 */
export function NewProposalDialog({
  open,
  jobId,
  kind: initialKind = "proposal",
  references = [],
  onClose,
}: {
  open: boolean;
  /** Preselected, when opened from a posting. */
  jobId?: string | null;
  /** The form it opens on; the dialog can still switch. */
  kind?: ProposalKind;
  /** Portfolio links picked on the preselected posting, cited as live products like the client's. */
  references?: PortfolioLink[];
  onClose: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [job, setJob] = useState(jobId ?? "");
  const [kind, setKind] = useState<ProposalKind>(initialKind);
  const [profile, setProfile] = useState(NO_PROFILE);
  const [instruction, setInstruction] = useState("");
  const [sender, setSender] = useState<string | null>(null);
  // Each opening starts on the form it was opened for.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setKind(initialKind);
  }

  const focused = useQuery({
    queryKey: ["freelancing", "jobs", "focused"],
    queryFn: () => request<{ items: JobCard[] }>("/api/v1/freelancing/jobs?focused=true&limit=200"),
    enabled: open,
  });
  const profiles = useQuery({
    queryKey: ["freelancing", "profiles"],
    queryFn: () => request<FreelancerProfile[]>("/api/v1/freelancing/profiles"),
    enabled: open,
  });

  const mailboxes = useQuery({
    queryKey: MAIL_KEY,
    queryFn: mail.mailboxes,
    enabled: open,
  });

  const jobs = focused.data?.items ?? [];
  const chosenJob = job || jobId || "";
  const email = kind === "email";
  const accounts = mailboxes.data ?? [];
  const from = sender ?? defaultSender(accounts)?.id ?? null;
  // Picked on the preselected posting; another posting picked here has none.
  const cited = chosenJob === jobId ? references : [];

  const generate = useMutation({
    mutationFn: () =>
      request<{ id: string; proposal_id: string }>("/api/v1/freelancing/proposals/generate", {
        method: "POST",
        body: JSON.stringify({
          job_id: chosenJob,
          kind,
          profile_id: profile === NO_PROFILE ? null : profile,
          mailbox_id: email ? from : null,
          instruction: instruction.trim() || null,
          references: cited,
        }),
      }),
    onSuccess: ({ proposal_id }) => {
      invalidateFreelancing(queryClient);
      onClose();
      router.push(proposalPath(proposal_id));
    },
  });

  // Offer the posting list whenever the preselected posting is in it; a posting
  // opened from elsewhere (not focused) stays implied.
  const showPostings = !jobId || jobs.some((j) => j.id === jobId);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{email ? "Draft an email" : "Draft a proposal"}</DialogTitle>
        </DialogHeader>

        <Tabs value={kind} onValueChange={(v) => setKind(v as ProposalKind)}>
          <TabsList className="w-full" aria-label="What to write">
            <TabsTrigger value="proposal">
              <FileSignature />
              Proposal
            </TabsTrigger>
            <TabsTrigger value="email">
              <Mail />
              Email
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {focused.isSuccess && !jobs.length && !jobId ? (
          <p className="text-muted-foreground text-[13px]">
            Focus a posting first.{" "}
            <Link href="/freelancing/jobs" className="text-foreground underline underline-offset-2">
              Search jobs
            </Link>
            .
          </p>
        ) : (
          <FieldGroup className="gap-3">
            {showPostings && (
              <FormField label="Posting">
                {(control) => (
                  <Select value={chosenJob} onValueChange={setJob}>
                    <SelectTrigger {...control} className="w-full">
                      <SelectValue placeholder="Pick a focused posting" />
                    </SelectTrigger>
                    <SelectContent>
                      {jobs.map((j) => (
                        <SelectItem key={j.id} value={j.id}>
                          {j.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            )}
            <FormField
              label="Write as"
              hint={profile === NO_PROFILE ? "From the posting and your note alone." : undefined}
            >
              {(control) => (
                <Select value={profile} onValueChange={setProfile} disabled={!profiles.data?.length}>
                  <SelectTrigger {...control} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_PROFILE}>No profile</SelectItem>
                    {(profiles.data ?? []).map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                        {p.is_default ? " (default)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            {email && (
              <FormField
                label="From"
                hint={
                  accounts.length
                    ? "Signed with this account's name, and sent from it."
                    : undefined
                }
              >
                {(control) =>
                  accounts.length ? (
                    <SenderSelect
                      {...control}
                      mailboxes={accounts}
                      value={from}
                      onChange={(box) => {
                        setSender(box.id);
                        rememberSender(box);
                      }}
                    />
                  ) : (
                    <p className="text-muted-foreground text-[13px]">
                      No email account yet: it is signed as your profile.{" "}
                      <Link href="/freelancing/email" className="text-foreground underline underline-offset-2">
                        Register one
                      </Link>
                    </p>
                  )
                }
              </FormField>
            )}
            <FormField
              label={email ? "To and lead with" : "Lead with"}
              hint={
                email
                  ? "Optional. Who it's to sets the greeting. A link here is read before writing."
                  : "Optional. A link here is read before writing."
              }
            >
              {(control) => (
                <Textarea
                  {...control}
                  rows={3}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder={LEAD_WITH[kind]}
                  className="min-h-16"
                />
              )}
            </FormField>
            {cited.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[13px] font-medium">
                  Portfolio links <span className="text-muted-foreground tabular-nums">{cited.length}</span>
                </p>
                <ul className="flex flex-wrap gap-1.5">
                  {cited.map((link) => (
                    <li
                      key={link.url}
                      title={link.url}
                      className="bg-brand/8 text-foreground max-w-48 truncate rounded-md px-2 py-0.5 text-xs font-medium"
                    >
                      {link.name}
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground text-xs">The draft aims at these as the target, never as your own work.</p>
              </div>
            )}
          </FieldGroup>
        )}

        {generate.error && <ErrorAlert>{(generate.error as Error).message}</ErrorAlert>}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="brand" disabled={!chosenJob || generate.isPending} onClick={() => generate.mutate()}>
            {generate.isPending ? <Spinner /> : <Sparkles />}
            Draft it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
