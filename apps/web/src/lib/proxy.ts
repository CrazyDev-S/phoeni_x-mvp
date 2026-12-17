/**
 * The proxy the desktop app's pages go through, set as the SmartProxy extension
 * sets one: a list of servers, one a line in SmartProxy's own format, and the
 * one in use, or none ("Direct"). Kept on this computer: a proxy is a way out
 * of this network, not something to share.
 *
 *   [SmartProxy Servers]
 *   host:port [PROTOCOL] [Name] [Username] [Password]
 *
 * Everything after host:port may be left off, as in SmartProxy, where the
 * protocol is then HTTP and the name is host:port. The app reaches the proxy
 * through a relay of its own (`src-tauri/src/proxy.rs`), so all four of
 * SmartProxy's protocols work, signed in.
 */
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

export const PROTOCOLS = ["HTTP", "HTTPS", "SOCKS4", "SOCKS5"] as const;
export type Protocol = (typeof PROTOCOLS)[number];

export interface ProxyServer {
  name: string;
  protocol: Protocol;
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface ProxySettings {
  servers: ProxyServer[];
  /** The name of the server in use; null is Direct. */
  active: string | null;
}

/** What sites see through a proxy, and how long asking took. */
export interface ProxyCheck {
  ip: string;
  ms: number;
}

const KEY = "phoenix.proxy";
const EMPTY: ProxySettings = { servers: [], active: null };
/** The line SmartProxy's export starts with. */
const HEADER = "[SmartProxy Servers]";
/** One server, as SmartProxy's import reads it, with the host and port parted by `:`, a comma or spaces. */
const LINE = /^([^\s:,[\]]+)(?::+|[\t ,]+)(\d{1,5})(?:\s+\[(\w+)\](?:\s+\[([^\]]*)\](?:\s+\[(.*?)\]\s+\[(.*)\])?)?)?$/u;

/** The servers in `text`, and the lines that are not one. */
export function parseProxies(text: string): { servers: ProxyServer[]; wrong: string[] } {
  const servers: ProxyServer[] = [];
  const wrong: string[] = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    if (!line || line.toLowerCase() === HEADER.toLowerCase()) continue;
    const match = LINE.exec(line);
    const protocol = (match?.[3] ?? "HTTP").toUpperCase() as Protocol;
    const port = Number(match?.[2]);
    if (!match || !PROTOCOLS.includes(protocol) || port < 1 || port > 65535) {
      wrong.push(line);
      continue;
    }
    const [, host, , , name, username = "", password = ""] = match;
    const server = { name: name?.trim() || `${host}:${port}`, protocol, host, port, username, password };
    // Chosen by name, as in SmartProxy, so a name is one server's only.
    if (servers.some((s) => s.name === server.name)) wrong.push(line);
    else servers.push(server);
  }
  return { servers, wrong };
}

/** The servers as SmartProxy exports them, so the list goes back and forth between the two. */
export function formatProxies(servers: ProxyServer[]): string {
  const lines = servers.map((s) => {
    const line = `${s.host}:${s.port} [${s.protocol}]`;
    if (s.username || s.password) return `${line} [${s.name}] [${s.username}] [${s.password}]`;
    return s.name === `${s.host}:${s.port}` ? line : `${line} [${s.name}]`;
  });
  return lines.length ? [HEADER, ...lines].join("\n") : "";
}

let cached: ProxySettings | null = null;
const listeners = new Set<() => void>();

function load(): ProxySettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    // Read back through the parser, so a hand-edited value cannot reach the app.
    const { servers } = parseProxies(formatProxies(Array.isArray(raw?.servers) ? raw.servers : []));
    const active = servers.some((s) => s.name === raw?.active) ? (raw.active as string) : null;
    return { servers, active };
  } catch {
    return EMPTY;
  }
}

function save(next: ProxySettings): void {
  cached = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage refused: the choice lasts until the app closes.
  }
  listeners.forEach((notify) => notify());
}

export function getProxySettings(): ProxySettings {
  if (typeof window === "undefined") return EMPTY;
  return (cached ??= load());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}

export function useProxySettings(): ProxySettings {
  return useSyncExternalStore(subscribe, getProxySettings, () => EMPTY);
}

/** Hear of every change to the settings, outside React (the Upwork browser). Returns the way to stop. */
export const onProxySettings = (notify: () => void) => subscribe(notify);

/** The server pages go through now, or null for Direct. */
export function activeProxy(settings: ProxySettings = getProxySettings()): ProxyServer | null {
  return settings.servers.find((s) => s.name === settings.active) ?? null;
}

/** One string per route, so a page knows when its way out has changed. */
export const routeOf = (server: ProxyServer | null) =>
  server ? `${server.protocol}://${server.username}:${server.password}@${server.host}:${server.port}` : "direct";

/** Go through this server from now on, or directly with null. Pages already open through a proxy switch at once. */
export async function chooseProxy(name: string | null): Promise<void> {
  const settings = getProxySettings();
  const server = settings.servers.find((s) => s.name === name) ?? null;
  await invoke("proxy_use", { server });
  save({ ...settings, active: server?.name ?? null });
}

/** Keep this list. The server in use stays in use if it is still listed, with its new details. */
export async function saveProxies(servers: ProxyServer[]): Promise<void> {
  const { active } = getProxySettings();
  const still = servers.find((s) => s.name === active) ?? null;
  // Setting a proxy cuts the lines open through the old one: only when it changed.
  if (routeOf(still) !== routeOf(activeProxy())) await invoke("proxy_use", { server: still });
  save({ servers, active: still?.name ?? null });
}

/** Ask, through the server, what address sites see. */
export const checkProxy = (server: ProxyServer) => invoke<ProxyCheck>("proxy_test", { server });
