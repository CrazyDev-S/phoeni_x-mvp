"use client";

import { useEffect, useState } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { autoApply, type ApplyQuestion } from "@/lib/auto-apply";

const PLACEHOLDER = /^(select|choose|please select|--)/i;
/** Few enough to show as buttons rather than a dropdown. */
const FEW = 5;

/** What only the user can answer. Answers are kept, so no form asks them twice. */
export function Questions({
  jobId,
  questions,
  busy,
  onAnswer,
}: {
  jobId: string;
  questions: ApplyQuestion[];
  busy: boolean;
  onAnswer: (answers: Record<string, string>) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const set = (label: string, value: string) => setAnswers((a) => ({ ...a, [label]: value }));
  const done = questions.every((q) => answers[q.label]?.trim());

  // Fetch hints from the backend and pre-fill any matched answers.
  useEffect(() => {
    autoApply.getHints(jobId).then(({ hints }) => {
      if (Object.keys(hints).length) {
        setAnswers((prev) => ({ ...hints, ...prev })); // hints fill blanks, don't overwrite user edits
      }
    }).catch(() => {/* hints are best-effort */});
  }, [jobId]);

  return (
    <form
      className="space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (done) onAnswer(answers);
      }}
    >
      {questions.map((q) => {
        const options = [...new Set(q.options)].filter((o) => o && !PLACEHOLDER.test(o));
        const choices = options.length ? options : q.type === "checkbox" ? ["Yes", "No"] : [];
        return (
          <FormField key={q.label} label={q.label}>
            {(control) => choices.length > FEW ? (
              <Select value={answers[q.label] ?? ""} onValueChange={(v) => set(q.label, v)}>
                <SelectTrigger {...control} className="w-full">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((o) => (
                    <SelectItem key={o} value={o}>
                      {o}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : choices.length ? (
              <div className="flex flex-wrap gap-1.5">
                {choices.map((o) => (
                  <Chip
                    key={o}
                    type="button"
                    active={answers[q.label] === o}
                    onClick={() => set(q.label, o)}
                    className="h-auto min-h-7 py-1 whitespace-normal"
                  >
                    {o}
                  </Chip>
                ))}
              </div>
            ) : (
              <Input {...control} value={answers[q.label] ?? ""} onChange={(e) => set(q.label, e.target.value)} />
            )}
          </FormField>
        );
      })}
      <Button type="submit" variant="brand" disabled={!done || busy}>
        Save and apply
      </Button>
    </form>
  );
}
