/**
 * The proxy the desktop app's pages go through, set as the SmartProxy extension
 * sets one: a list of servers, one a line, and the one in use, or none
 * ("Direct"). Kept on this computer: a proxy is a way out of this network, not
 * something to share. A line is a provider's list line or SmartProxy's own:
 *
 *   host:port:username:password
 *   host:port [PROTOCOL] [Name] [Username] [Password]
 *
 * Everything after host:port may be left off, as in SmartProxy, where the
 * protocol is then HTTP and the name is host:port; servers left unnamed on the
 * same host:port (a provider's gateway, one login a session or country) are
 * numbered: host:port, host:port #2. The app reaches the proxy through a relay
 * of its own (`src-tauri/src/proxy.rs`), so all four of SmartProxy's protocols
 * work, signed in.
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
/** One server as providers list them, HTTP: host:port:username:password, the password to the line's end. */
const SHORT = /^([^\s:,[\]]+):(\d{1,5}):([^\s:]+):(.*)$/u;

/** The servers in `text`, and the lines that are not one. */
export function parseProxies(text: string): { servers: ProxyServer[]; wrong: string[] } {
  const servers: ProxyServer[] = [];
  const wrong: string[] = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    if (!line || line.toLowerCase() === HEADER.toLowerCase()) continue;
    const long = LINE.exec(line);
    const short = long ? null : SHORT.exec(line);
    const protocol = (long?.[3] ?? "HTTP").toUpperCase() as Protocol;
    const port = Number((long ?? short)?.[2]);
    if (!(long || short) || !PROTOCOLS.includes(protocol) || port < 1 || port > 65535) {
      wrong.push(line);
      continue;
    }
    const [host, named, username = "", password = ""] = long
      ? [long[1], long[4]?.trim(), long[5], long[6]]
      : [short![1], undefined, short![3], short![4]];
    // Chosen by name, as in SmartProxy, so a name is one server's only: one
    // given twice is a mistake, one left off is numbered.
    const name = named || unusedName(servers, `${host}:${port}`);
    if (servers.some((s) => s.name === name)) wrong.push(line);
    else servers.push({ name, protocol, host, port, username, password });
  }
  return { servers, wrong };
}

/** `base`, or `base #2`, `#3`… when servers before it took it. */
function unusedName(servers: ProxyServer[], base: string): string {
  let name = base;
  for (let n = 2; servers.some((s) => s.name === name); n++) name = `${base} #${n}`;
  return name;
}

/**
 * The servers one a line, each as short as reads back the same: host:port, or
 * host:port:username:password, for an HTTP server left unnamed, and
 * SmartProxy's form for the rest, under its header, so its export goes back
 * and forth between the two.
 */
export function formatProxies(servers: ProxyServer[]): string {
  const before: ProxyServer[] = [];
  let smart = false;
  const lines = servers.map((s) => {
    const unnamed = s.name === unusedName(before, `${s.host}:${s.port}`);
    before.push(s);
    const plain = unnamed && s.protocol === "HTTP";
    if (plain && !s.username && !s.password) return `${s.host}:${s.port}`;
    if (plain && /^[^\s:]+$/.test(s.username) && s.password === s.password.trim()) {
      return `${s.host}:${s.port}:${s.username}:${s.password}`;
    }
    smart = true;
    const line = `${s.host}:${s.port} [${s.protocol}]`;
    if (s.username || s.password) return `${line} [${s.name}] [${s.username}] [${s.password}]`;
    return unnamed ? line : `${line} [${s.name}]`;
  });
  return (smart ? [HEADER, ...lines] : lines).join("\n");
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
