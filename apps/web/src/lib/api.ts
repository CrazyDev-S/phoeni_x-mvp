"use client";

/**
 * Browser-side API access.
 *
 * The access token lives in memory plus sessionStorage; the refresh token in
 * localStorage. A 401 triggers exactly one refresh attempt, and concurrent
 * callers share it rather than each firing their own.
 */
import { createApi, toApiError, type TokenStore } from "@phoenix/api-types";
import { toast } from "sonner";

import { isDesktop, revealFile, saveToDownloads } from "@/lib/desktop";
import { styleFields } from "@/lib/resume-style";
import { serverAddress } from "@/lib/server-address";

export const API_URL = serverAddress();

const ACCESS_KEY = "ra.access";
const REFRESH_KEY = "ra.refresh";

let memoryAccess: string | null = null;
let refreshing: Promise<string | null> | null = null;

export const tokens = {
  access(): string | null {
    if (memoryAccess) return memoryAccess;
    if (typeof window === "undefined") return null;
    memoryAccess = window.sessionStorage.getItem(ACCESS_KEY);
    return memoryAccess;
  },
  refresh(): string | null {
    if (typeof window === "undefined") return null;
    return window.localStorage.getItem(REFRESH_KEY);
  },
  save(access: string, refresh: string) {
    memoryAccess = access;
    window.sessionStorage.setItem(ACCESS_KEY, access);
    window.localStorage.setItem(REFRESH_KEY, refresh);
  },
  clear() {
    memoryAccess = null;
    if (typeof window === "undefined") return;
    window.sessionStorage.removeItem(ACCESS_KEY);
    window.localStorage.removeItem(REFRESH_KEY);
  },
};

const store: TokenStore = { get: () => tokens.access() };

export const api = createApi({
  baseUrl: API_URL,
  tokens: store,
  onUnauthorized: () => {
    /* handled per-request in `request` below */
  },
});

async function tryRefresh(): Promise<string | null> {
  const refresh = tokens.refresh();
  if (!refresh) return null;
  // Share one in-flight refresh across concurrent 401s.
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refresh }),
      });
      if (!res.ok) {
        tokens.clear();
        return null;
      }
      const data = (await res.json()) as { access_token: string; refresh_token: string };
      tokens.save(data.access_token, data.refresh_token);
      return data.access_token;
    } finally {
      // Let the next 401 start a fresh attempt.
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

/** Raw fetch with auth, one transparent refresh, and normalized errors. */
export async function request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await send(path, init);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** The same, for a picture or a file: an <img> or a link cannot sign in. */
export async function requestBlob(path: string): Promise<Blob> {
  return (await send(path)).blob();
}

async function send(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const headers = new Headers(init.headers);
  // A FormData body sets its own multipart boundary; forcing JSON would break it.
  if (!headers.has("Content-Type") && init.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const access = tokens.access();
  if (access) headers.set("Authorization", `Bearer ${access}`);

  const res = await fetch(`${API_URL}${path}`, { ...init, headers });

  if (res.status === 401 && retry) {
    const fresh = await tryRefresh();
    if (fresh) return send(path, init, false);
    tokens.clear();
    if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
      window.location.href = "/login";
    }
  }

  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = { detail: await res.text() };
    }
    throw toApiError(res.status, body);
  }
  return res;
}

/** Download a generated document without ever persisting it server-side. */
export function downloadDocx(
  body: Record<string, unknown>,
  fallbackName = "Resume.docx",
): Promise<void> {
  return downloadExport("docx", body, fallbackName);
}

/**
 * The same document as `downloadDocx`, as a PDF. The server converts the
 * .docx itself, so the two never differ - it takes a few seconds longer.
 */
export function downloadPdf(
  body: Record<string, unknown>,
  fallbackName = "Resume.pdf",
): Promise<void> {
  return downloadExport("pdf", body, fallbackName.replace(/\.docx$/i, ".pdf"));
}

async function downloadExport(
  format: "docx" | "pdf",
  body: Record<string, unknown>,
  fallbackName: string,
): Promise<void> {
  // The chosen look rides along with every download, so the file matches the
  // preview wherever the button is. The ATS version has no look to choose, and
  // a caller that names its own template wins.
  const look = body.profile === "ats_plain" ? {} : styleFields();
  const headers = new Headers({ "Content-Type": "application/json" });
  const access = tokens.access();
  if (access) headers.set("Authorization", `Bearer ${access}`);

  const res = await fetch(`${API_URL}/api/v1/remote/export/${format}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...look, ...body }),
  });
  if (!res.ok) throw toApiError(res.status, await res.json().catch(() => null));

  const blob = await res.blob();
  const name = filenameFrom(res.headers.get("content-disposition")) ?? fallbackName;
  if (isDesktop()) {
    // An app window has no downloads bar, so say where the file went.
    const path = await saveToDownloads(blob, name);
    toast.success("Saved to Downloads", {
      description: path.split(/[\\/]/).pop(),
      action: { label: "Show file", onClick: () => void revealFile(path) },
    });
    return;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke on the next tick; revoking synchronously can cancel the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function filenameFrom(header: string | null): string | undefined {
  if (!header) return undefined;
  // Prefer RFC 5987 - it carries the real name when it has non-ASCII characters.
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) return decodeURIComponent(star[1]);
  const plain = /filename="([^"]+)"/i.exec(header);
  return plain?.[1];
}
