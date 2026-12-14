"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { ErrorAlert } from "@/components/error-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { type Found, OUTREACH_KEY, type Overview, listKey, outreach } from "@/lib/outreach";
import { cn } from "@/lib/utils";

const ACCEPT = ".xlsx,.xlsm,.csv";

export function UploadDialog({
  overview,
  open,
  onOpenChange,
  onUploaded,
}: {
  overview: Overview;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUploaded: (listId: string) => void;
}) {
  const client = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [resume, setResume] = useState(overview.resumes[0]?.id ?? "");
  const [mailbox, setMailbox] = useState(overview.mailboxes[0]?.id ?? "");
  const [angle, setAngle] = useState("");
  const upload = useMutation({
    mutationFn: () => outreach.upload(file!, { base_resume_id: resume, mailbox_id: mailbox, angle }),
    onSuccess: ({ list, found }) => {
      client.setQueryData(listKey(list.id), list);
      void client.invalidateQueries({ queryKey: OUTREACH_KEY, exact: true });
      toast.success(summary(found));
      onUploaded(list.id);
      onOpenChange(false);
    },
  });

  const take = (files: FileList | null) => {
    const next = files?.[0];
    if (next) setFile(next);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Upload an email list</DialogTitle>
        </DialogHeader>
        {upload.error && <ErrorAlert>{(upload.error as Error).message}</ErrorAlert>}

        <button
          type="button"
          onClick={() => picker.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            take(e.dataTransfer.files);
          }}
          className={cn(
            "flex h-32 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed text-center transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            over ? "border-brand bg-brand-soft/60 scale-[1.02]" : "hover:bg-muted/50",
            file && !over && "border-success/50 bg-success/5",
          )}
        >
          {file ? (
            <>
              <FileSpreadsheet className="text-success size-6" />
              <span className="text-[13px] font-medium">{file.name}</span>
              <span className="text-muted-foreground text-xs">Choose another file</span>
            </>
          ) : (
            <>
              <Upload className={cn("text-muted-foreground size-6 transition-transform", over && "-translate-y-1")} />
              <span className="text-[13px] font-medium">Drop an Excel file or click to choose</span>
              <span className="text-muted-foreground text-xs">.xlsx or .csv, any layout: every email address is found</span>
            </>
          )}
        </button>
        <input ref={picker} type="file" accept={ACCEPT} hidden onChange={(e) => take(e.target.files)} />

        <div className={cn("grid gap-2", overview.mailboxes.length > 0 && "sm:grid-cols-2")}>
          <Select value={resume} onValueChange={setResume}>
            <SelectTrigger aria-label="Resume to send" className="w-full">
              <SelectValue placeholder="Resume to send" />
            </SelectTrigger>
            <SelectContent>
              {overview.resumes.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.display_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {overview.mailboxes.length > 0 && (
            <Select value={mailbox} onValueChange={setMailbox}>
              <SelectTrigger aria-label="Send from" className="w-full">
                <SelectValue placeholder="Send from" />
              </SelectTrigger>
              <SelectContent>
                {overview.mailboxes.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <Input
          aria-label="Your angle"
          value={angle}
          maxLength={1000}
          placeholder="Your angle (optional), e.g. open to senior platform roles, remote"
          onChange={(e) => setAngle(e.target.value)}
        />

        <Button
          variant="brand"
          className="justify-self-end"
          disabled={!file || upload.isPending}
          onClick={() => upload.mutate()}
        >
          {upload.isPending ? <Spinner /> : <Upload />}
          Read the list
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function summary(found: Found): string {
  const extra = [
    found.duplicates && `${found.duplicates} duplicate${found.duplicates === 1 ? "" : "s"} dropped`,
    found.invalid && `${found.invalid} invalid`,
    found.already_emailed && `${found.already_emailed} already emailed, skipped`,
    found.over_limit && `${found.over_limit} past the 1,000 limit`,
  ].filter(Boolean);
  const head = `${found.added} address${found.added === 1 ? "" : "es"} found`;
  return extra.length ? `${head} (${extra.join(", ")})` : head;
}
