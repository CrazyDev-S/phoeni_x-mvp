import { Rocket } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { boardLinks, hostOf, isInjectable, type TargetTab } from "@/lib/page";
import { ErrorNote } from "../../components";

interface Sent {
  added: number;
  problems: { link: string; problem: string }[];
}

/**
 * Queue the jobs in these tabs for Auto apply, whichever job site led to them.
 *
 * The page is read here, in the user's own browser, so a posting behind a
 * sign-in works and the server never visits the job site.
 */
export function AutoApplyButton({
  tabs,
  portalUrl,
  children,
}: {
  tabs: TargetTab[];
  portalUrl: string;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pages = tabs.filter((tab) => isInjectable(tab.url)).slice(0, 50);

  async function send() {
    setBusy(true);
    setSent(null);
    setError(null);
    try {
      const body = {
        pages: await Promise.all(
          // A page Chrome will not let us read still has its address.
          pages.map(async (tab) => ({ url: tab.url, links: await boardLinks(tab.tabId).catch(() => []) })),
        ),
      };
      setSent(await api<Sent>("/api/v1/remote/auto-apply/jobs", { method: "POST", body: JSON.stringify(body) }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <Button variant="outline" className="h-10 w-full" disabled={busy || !pages.length} onClick={() => void send()}>
        {busy ? <Spinner /> : <Rocket />}
        {children}
      </Button>
      {Boolean(sent?.added) && (
        <p className="text-success text-center text-[11px]">
          <a href={`${portalUrl}/remote/auto-apply`} target="_blank" rel="noreferrer" className="underline">
            {sent!.added === 1 ? "In your Auto apply queue" : `${sent!.added} in your Auto apply queue`}
          </a>
        </p>
      )}
      {sent?.problems.map((p) => (
        <ErrorNote key={p.link}>
          {hostOf(p.link)}: {p.problem}
        </ErrorNote>
      ))}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
