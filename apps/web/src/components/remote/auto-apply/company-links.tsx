"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { AUTO_APPLY_KEY, autoApply, type ApplyCompany } from "@/lib/auto-apply";

/** Companies to apply to whether or not their job site is on. */
export function CompanyLinks({ companies }: { companies: ApplyCompany[] }) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: AUTO_APPLY_KEY });
  const [links, setLinks] = useState("");
  const add = useMutation({
    mutationFn: () => autoApply.addCompanies(links.split(/[\s,]+/).filter(Boolean)),
    onSuccess: (result) => {
      // What could not be read stays in the box, to be fixed.
      setLinks(result.problems.map((p) => p.link).join("\n"));
      refresh();
    },
  });
  const remove = useMutation({ mutationFn: autoApply.removeCompany, onSuccess: refresh });
  const error = (add.error ?? remove.error) as Error | null;

  return (
    <>
      {error && <ErrorAlert>{error.message}</ErrorAlert>}
      <FormField label="Other companies, one link per line">
        {(control) => (
          <Textarea
            {...control}
            styleBar="off"
            rows={2}
            value={links}
            onChange={(e) => setLinks(e.target.value)}
            placeholder="https://company.com/careers"
          />
        )}
      </FormField>
      {add.data?.problems.map((p) => (
        <p key={p.link} className="text-destructive text-xs break-all">
          {p.link}: {p.problem}
        </p>
      ))}
      <Button
        variant="outline"
        size="sm"
        className="justify-self-start"
        disabled={!links.trim() || add.isPending}
        onClick={() => add.mutate()}
      >
        {add.isPending && <Spinner />}
        Add companies
      </Button>

      {companies.length > 0 && (
        <ul className="max-h-40 min-w-0 divide-y overflow-y-auto rounded-md border">
          {companies.map((c) => (
            <li key={c.id} className="flex h-9 items-center gap-2 px-3 text-[13px]">
              <span className="truncate font-medium">{c.name}</span>
              <span className={c.problem ? "text-destructive truncate text-xs" : "text-muted-foreground text-xs capitalize"}>
                {c.problem || c.ats}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                className="ml-auto"
                aria-label={`Remove ${c.name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(c.id)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
