"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Mail, Save, Trash2 } from "lucide-react";
import { useState } from "react";

import { ErrorAlert } from "@/components/error-alert";
import { Hint, Row } from "@/components/settings/section";
import { StatusBadge, type Tone } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { request } from "@/lib/api";

const BASE = "/api/v1/shared/email-finder/services";
const KEY = ["email-services"];

type Status = "none" | "ready" | "out" | "refused";

interface EmailService {
  name: string;
  label: string;
  finds: string;
  key_url: string;
  status: Status;
  masked_key: string;
  detail: string;
}

const STATUS: Record<Status, { tone: Tone; text: string }> = {
  none: { tone: "neutral", text: "No key" },
  ready: { tone: "ok", text: "Ready" },
  out: { tone: "warn", text: "Out of credits" },
  refused: { tone: "bad", text: "Key refused" },
};

/**
 * The contact services the watch card's email finder asks, in its order, each
 * with the user's own free key. The chain stops at the first verified email,
 * so later services only spend credits when earlier ones find nothing.
 */
export function EmailFinderKeys() {
  const { data, isPending } = useQuery({ queryKey: KEY, queryFn: () => request<EmailService[]>(BASE) });

  return (
    <>
      <Hint>
        Find a client&apos;s verified email from their LinkedIn, on the Upwork watch card. Make a free account at each
        service and paste its API key. They&apos;re asked in this order and stop at the first verified email, which is
        then shared with your team.
      </Hint>
      <ul className="mt-2">
        {isPending
          ? [0, 1, 2, 3].map((i) => (
              <li key={i} className="py-1.5">
                <Skeleton className="h-6 w-full" />
              </li>
            ))
          : data?.map((service, index) => <ServiceRow key={service.name} service={service} step={index + 1} />)}
      </ul>
    </>
  );
}

function ServiceRow({ service, step }: { service: EmailService; step: number }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });

  const save = useMutation({
    mutationFn: () =>
      request(`${BASE}/${service.name}`, { method: "PUT", body: JSON.stringify({ api_key: key.trim() }) }),
    onSuccess: () => {
      setKey("");
      setEditing(false);
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => request(`${BASE}/${service.name}`, { method: "DELETE" }),
    onSuccess: () => void refresh(),
  });
  const status = STATUS[service.status];

  return (
    <li>
      <Row icon={Mail} className="sm:flex-nowrap">
        <span className="text-subtle w-3 shrink-0 font-mono text-[11px] tabular-nums">{step}</span>
        <span className="w-20 shrink-0 text-[13px] font-medium">{service.label}</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{service.finds}</span>
        {service.masked_key && (
          <span className="text-muted-foreground shrink-0 font-mono text-xs">{service.masked_key}</span>
        )}
        <StatusBadge tone={status.tone} title={service.detail || undefined}>
          {status.text}
        </StatusBadge>
        <Button asChild size="xs" variant="ghost">
          <a href={service.key_url} target="_blank" rel="noreferrer">
            Get a free key
            <ExternalLink data-icon="inline-end" />
          </a>
        </Button>
        <Button size="xs" variant="outline" onClick={() => setEditing((open) => !open)}>
          {service.status === "none" ? "Add key" : "Replace"}
        </Button>
        {service.status !== "none" && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove the ${service.label} key`}
            title={`Remove the ${service.label} key`}
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? <Spinner /> : <Trash2 />}
          </Button>
        )}
      </Row>

      {service.detail && service.status !== "ready" && (
        <Hint className="pb-1.5 pl-6">{service.detail}</Hint>
      )}
      {editing && (
        <form
          className="flex gap-2 pb-2 pl-6"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Input
            type="password"
            autoFocus
            autoComplete="off"
            placeholder={`${service.label} API key`}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            className="h-7 max-w-sm text-xs"
          />
          <Button type="submit" size="sm" disabled={key.trim().length < 8 || save.isPending}>
            {save.isPending ? <Spinner /> : <Save />}
            Save
          </Button>
        </form>
      )}
      {save.isError && (
        <div className="pb-2 pl-6">
          <ErrorAlert>{(save.error as Error).message}</ErrorAlert>
        </div>
      )}
    </li>
  );
}
