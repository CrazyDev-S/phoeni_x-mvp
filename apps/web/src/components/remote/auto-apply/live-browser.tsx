"use client";

import { Hand, Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { API_URL, tokens } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The page's own size on the server; clicks are sent in its coordinates. */
const WIDTH = 1280;
const HEIGHT = 800;
const BUTTONS = ["left", "middle", "right"];

/**
 * The embedded browser: a job's page as it runs, streamed from the server.
 * While the job waits for a person (`yours`), mouse and keyboard go to the page.
 * `children` is what the job is doing, on a line below the address. When the
 * stream ends its last frame stays, until the page's own picture replaces it.
 */
export function LiveBrowser({
  jobId,
  url,
  yours,
  children,
  className,
}: {
  jobId: string;
  url: string;
  yours: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const socket = useRef<WebSocket | null>(null);
  // "left": it ended after showing the page, whose last frame is still drawn.
  const [state, setState] = useState<"opening" | "live" | "left" | "ended">("opening");

  useEffect(() => {
    let closed = false;
    const ws = new WebSocket(`${API_URL.replace(/^http/, "ws")}/api/v1/remote/auto-apply/jobs/${jobId}/live`);
    ws.binaryType = "blob";
    socket.current = ws;
    setState("opening");
    ws.onopen = () => ws.send(JSON.stringify({ token: tokens.access() }));
    ws.onmessage = async (event) => {
      const picture = await createImageBitmap(event.data as Blob);
      if (!closed) {
        canvas.current?.getContext("2d")?.drawImage(picture, 0, 0, WIDTH, HEIGHT);
        setState("live");
      }
      picture.close();
    };
    ws.onclose = () => !closed && setState((s) => (s === "live" ? "left" : "ended"));
    return () => {
      closed = true;
      ws.close();
    };
  }, [jobId]);

  // React's own wheel listener is passive, so it cannot stop the portal scrolling too.
  useEffect(() => {
    const el = canvas.current;
    if (!el || !yours) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      emit({ type: "wheel", dy: e.deltaY });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [yours]);

  function emit(event: Record<string, unknown>) {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(event));
  }

  function mouse(type: "move" | "down" | "up", e: React.MouseEvent) {
    const box = e.currentTarget.getBoundingClientRect();
    emit({
      type,
      x: ((e.clientX - box.left) / box.width) * WIDTH,
      y: ((e.clientY - box.top) / box.height) * HEIGHT,
      button: BUTTONS[e.button] ?? "left",
    });
  }

  return (
    <div
      className={cn(
        "bg-card overflow-hidden rounded-lg border transition-shadow",
        yours && "border-brand ring-brand/30 ring-4",
        className,
      )}
    >
      <div className="bg-muted/60 flex h-9 items-center gap-2 border-b px-3">
        <span
          aria-hidden
          className={cn("size-2 rounded-full", state === "live" ? "bg-success animate-pulse" : "bg-border")}
        />
        <span className="bg-card text-muted-foreground flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 text-xs">
          <Lock className="size-3 shrink-0" />
          <span className="truncate">{url.replace(/^https?:\/\//, "")}</span>
        </span>
        {yours && (
          <span className="text-brand-ink flex shrink-0 items-center gap-1 text-xs font-semibold">
            <Hand className="size-3.5" />
            Your turn
          </span>
        )}
      </div>
      {children != null && (
        <div className="flex min-h-9 items-center gap-2 border-b px-3 py-1 text-xs font-medium">{children}</div>
      )}
      <div className="relative">
        <canvas
          ref={canvas}
          width={WIDTH}
          height={HEIGHT}
          tabIndex={yours ? 0 : -1}
          aria-label="Embedded browser"
          className={cn("bg-muted/40 block w-full outline-none", yours ? "cursor-default" : "pointer-events-none")}
          onMouseMove={(e) => e.buttons && mouse("move", e)}
          onMouseDown={(e) => {
            e.currentTarget.focus();
            mouse("down", e);
          }}
          onMouseUp={(e) => mouse("up", e)}
          onContextMenu={(e) => e.preventDefault()}
          onPaste={(e) => emit({ type: "text", text: e.clipboardData.getData("text") })}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            e.preventDefault();
            emit(e.key.length === 1 ? { type: "text", text: e.key } : { type: "key", key: e.key });
          }}
        />
        {(state === "opening" || state === "ended") && (
          <p className="text-muted-foreground absolute inset-0 grid place-items-center text-[13px]">
            {state === "opening" ? "Opening the browser" : "This page has closed"}
          </p>
        )}
      </div>
    </div>
  );
}
