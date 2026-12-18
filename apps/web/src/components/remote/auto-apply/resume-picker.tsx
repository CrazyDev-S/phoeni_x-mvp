"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ApplyJob, AutoApply } from "@/lib/auto-apply";
import { autoApply } from "@/lib/auto-apply";

interface Props {
  job: ApplyJob;
  resumes: AutoApply["resumes"];
  onDone: () => void;
}

/** Shown when a job is paused at the Resume step (auto_resume is off). */
export function ResumePicker({ job, resumes, onDone }: Props) {
  const [selected, setSelected] = useState(resumes[0]?.id ?? "");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await autoApply.pickResume(job.id, selected);
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-sm font-medium">Choose a resume for this job</p>
      <Select value={selected} onValueChange={setSelected}>
        <SelectTrigger className="w-full">
          <SelectValue placeholder="Pick a resume" />
        </SelectTrigger>
        <SelectContent>
          {resumes.map((r) => (
            <SelectItem key={r.id} value={r.id}>
              {r.display_name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="brand" disabled={!selected || busy} onClick={submit}>
          {busy ? "Tailoring…" : "Tailor & apply"}
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href="/remote/resumes/new?then=auto-apply">
            <Plus />
            Generate new
          </Link>
        </Button>
      </div>
    </div>
  );
}
