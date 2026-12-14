"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

import { API_URL } from "@/lib/api";
import { isDesktop } from "@/lib/desktop";
import { reachable } from "@/lib/server-address";

import { ServerForm } from "./server-form";

/**
 * The desktop app opens whether or not its server is there, and every page
 * would then fail in its own way, Settings included. So the app asks once as it
 * opens, and when nothing answers shows the one thing that helps. Never after
 * that: a dropped connection must not take an unsaved draft off the screen.
 */
export function ServerGate({ children }: { children: React.ReactNode }) {
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (isDesktop()) void reachable(API_URL).then((ok) => setMissing(!ok));
  }, []);

  if (!missing) return children;

  return (
    <main className="bg-background grid min-h-svh place-items-center p-4">
      <section className="page-enter bg-card w-full max-w-[400px] rounded-lg border p-5">
        <Image
          src="/phoenix-mark.png"
          alt="PhoeniX"
          width={512}
          height={512}
          priority
          className="mx-auto size-14 object-contain"
        />
        <h1 className="mt-2 text-center text-lg font-semibold">Can’t reach PhoeniX</h1>
        <p className="text-muted-foreground mt-1 mb-4 text-center text-[13px]">
          Check your connection, or enter the server’s new address.
        </p>
        <ServerForm />
      </section>
    </main>
  );
}
