"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { FormField } from "@/components/form-field";
import { CompanyLinks } from "@/components/remote/auto-apply/company-links";
import { SiteList } from "@/components/remote/auto-apply/site-list";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { AUTO_APPLY_KEY, autoApply, type AutoApply } from "@/lib/auto-apply";

/**
 * Where to look, for which jobs, and how many to apply to a day. On a wide
 * screen it opens over the job list, beside the job's page rather than on it,
 * so the page stays in sight while this changes what happens on it.
 */
export function SetupDialog({
  data,
  open,
  onOpenChange,
}: {
  data: AutoApply;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const [sites, setSites] = useState(data.sites);
  const [titles, setTitles] = useState(data.titles.join(", "));
  const [places, setPlaces] = useState(data.places.join(", "));
  const [limit, setLimit] = useState(String(data.daily_limit));
  const [proxyUrl, setProxyUrl] = useState(data.proxy_url ?? "");
  const save = useMutation({
    mutationFn: () =>
      autoApply.change({
        sites,
        titles: titles.split(","),
        places: places.split(","),
        daily_limit: Math.min(200, Math.max(1, Number(limit) || 50)),
        proxy_url: proxyUrl.trim() || null,
      }),
    onSuccess: (next) => {
      client.setQueryData(AUTO_APPLY_KEY, next);
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl lg:left-4 lg:translate-x-0">
        <DialogHeader>
          <DialogTitle>Where to apply</DialogTitle>
        </DialogHeader>
        {save.error && <ErrorAlert>{(save.error as Error).message}</ErrorAlert>}

        <SiteList sites={data.job_sites} on={sites} onChange={setSites} />
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_7rem]">
          <FormField label="Job titles with">
            {(control) => (
              <Input {...control} value={titles} onChange={(e) => setTitles(e.target.value)} placeholder="engineer, developer" />
            )}
          </FormField>
          <FormField label="Remote in">
            {(control) => (
              <Input {...control} value={places} onChange={(e) => setPlaces(e.target.value)} placeholder="Any place" />
            )}
          </FormField>
          <FormField label="Most per day">
            {(control) => (
              <Input {...control} type="number" min={1} max={200} value={limit} onChange={(e) => setLimit(e.target.value)} />
            )}
          </FormField>
        </div>
        <FormField
          label="Proxy URL"
          hint="Route the AI browser through your own machine so the ATS sees your IP — e.g. socks5://your-ip:1080"
        >
          {(control) => (
            <Input
              {...control}
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="socks5://your-ip:1080  (optional)"
              className="font-mono text-xs"
            />
          )}
        </FormField>
        <CompanyLinks companies={data.companies} />

        <Button variant="brand" className="justify-self-end" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Spinner />}
          Save
        </Button>
      </DialogContent>
    </Dialog>
  );
}
