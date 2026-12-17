"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Pencil, RotateCw, Shield } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Chip, ChipRow } from "@/components/ui/chip";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  activeProxy,
  checkProxy,
  chooseProxy,
  formatProxies,
  getProxySettings,
  parseProxies,
  routeOf,
  saveProxies,
  useProxySettings,
} from "@/lib/proxy";
import { cn } from "@/lib/utils";

const FORMAT = "[SmartProxy Servers]\nhost:port [SOCKS5] [Name] [Username] [Password]\nhost:port [HTTP] [Name]";

/**
 * The proxy the app's pages go through, one click from any other: Direct, or
 * one of the user's servers, with what sites see through it. The list is
 * edited here as SmartProxy writes it, so its export pastes straight in. It
 * opens in place, never over the page it changes.
 */
export function ProxyBar() {
  const bar = useRef<HTMLDivElement>(null);
  const settings = useProxySettings();
  const active = activeProxy(settings);
  const [editing, setEditing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [problem, setProblem] = useState("");
  const check = useQuery({
    queryKey: ["proxy-check", routeOf(active)],
    queryFn: () => checkProxy(active!),
    enabled: active !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });

  // The page below is sized to the window: it makes room for this bar, at
  // whatever height the bar is, the gap after it (space-y-3) included.
  useEffect(() => {
    const el = bar.current;
    const page = el?.parentElement;
    if (!el || !page) return;
    const measure = () => page.style.setProperty("--above", `${el.offsetHeight + 12}px`);
    const watching = new ResizeObserver(measure);
    watching.observe(el);
    return () => {
      watching.disconnect();
      page.style.removeProperty("--above");
    };
  }, []);

  const choose = async (name: string | null) => {
    if (name === settings.active || switching) return;
    setProblem("");
    setSwitching(true);
    try {
      await chooseProxy(name);
    } catch (error) {
      setProblem(String(error));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <Panel ref={bar} className="px-3 py-1.5">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex items-center gap-1.5 text-xs font-semibold">
          <Shield className={cn("size-3.5 transition-colors", active ? "text-primary" : "text-muted-foreground")} />
          Proxy
        </span>
        <ChipRow>
          <Chip size="sm" active={!active} disabled={switching} onClick={() => choose(null)}>
            Direct
          </Chip>
          {settings.servers.map((server) => (
            <Chip
              key={server.name}
              size="sm"
              active={server.name === settings.active}
              disabled={switching}
              title={`${server.protocol} ${server.host}:${server.port}${server.username ? `, as ${server.username}` : ""}`}
              onClick={() => choose(server.name)}
            >
              {server.name}
              <span className="text-[10px] opacity-60">{server.protocol}</span>
            </Chip>
          ))}
        </ChipRow>

        {problem ? (
          <Trouble text={problem} />
        ) : active && check.isFetching ? (
          <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Spinner className="size-3" />
            Checking {active.name}
          </span>
        ) : active && check.error ? (
          <Trouble text={String(check.error)} onRetry={() => check.refetch()} />
        ) : active && check.data ? (
          <span className="flex items-center gap-1.5 text-xs">
            <span className="bg-success size-1.5 rounded-full" />
            Sites see <span className="font-medium tabular-nums">{check.data.ip}</span>
            <span className="text-muted-foreground tabular-nums">{check.data.ms} ms</span>
            <Button size="icon-xs" variant="ghost" aria-label="Check again" onClick={() => check.refetch()}>
              <RotateCw />
            </Button>
          </span>
        ) : null}

        <Button size="xs" variant="ghost" className="ml-auto" aria-expanded={editing} onClick={() => setEditing((e) => !e)}>
          <Pencil />
          {settings.servers.length ? "Edit list" : "Add proxies"}
        </Button>
      </div>
      {editing && <ProxyList onDone={() => setEditing(false)} />}
    </Panel>
  );
}

function Trouble({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <span className="text-destructive flex min-w-0 items-center gap-1.5 text-xs" title={text}>
      <AlertCircle className="size-3.5 shrink-0" />
      <span className="truncate">{text}</span>
      {onRetry && (
        <Button size="icon-xs" variant="ghost" aria-label="Check again" onClick={onRetry}>
          <RotateCw />
        </Button>
      )}
    </span>
  );
}

/** The servers, one a line, as SmartProxy imports and exports them. */
function ProxyList({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState(() => formatProxies(getProxySettings().servers));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const { servers, wrong } = parseProxies(text);

  const save = async () => {
    setSaving(true);
    setProblem("");
    try {
      await saveProxies(servers);
      onDone();
    } catch (error) {
      setProblem(String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="animate-in fade-in-0 slide-in-from-top-1 mt-1.5 space-y-2 border-t pt-2 pb-0.5 duration-150">
      <Textarea
        styleBar="off"
        spellCheck={false}
        autoFocus
        aria-label="Proxy servers, one a line"
        aria-invalid={wrong.length > 0 || undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && !wrong.length && void save()}
        placeholder={FORMAT}
        className="max-h-48 font-mono text-xs"
      />
      <div className="flex flex-wrap items-center gap-2">
        {wrong.length > 0 ? (
          <p className="text-destructive min-w-0 flex-1 text-[11px]">
            Not a server: <span className="font-mono">{wrong.join("  ·  ")}</span>. Each needs host:port, then HTTP,
            HTTPS, SOCKS4 or SOCKS5, and a name no other has.
          </p>
        ) : problem ? (
          <p className="text-destructive min-w-0 flex-1 text-[11px]">{problem}</p>
        ) : (
          <p className="text-muted-foreground min-w-0 flex-1 text-[11px]">
            A SmartProxy export pastes in as it is. Kept on this computer only.
          </p>
        )}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="brand" disabled={saving || wrong.length > 0} onClick={save}>
          {saving && <Spinner />}
          Save {servers.length === 1 ? "1 server" : `${servers.length} servers`}
        </Button>
      </div>
    </div>
  );
}
