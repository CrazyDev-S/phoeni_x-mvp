"use client";

import { useQuery } from "@tanstack/react-query";

import { type ExtensionState, extensionState } from "@/lib/extension-bridge";

/** Whether the PhoeniX extension, which sends the outbox, runs in this browser. Undefined while it is asked. */
export function useExtension(): ExtensionState | undefined {
  return useQuery({
    queryKey: ["extension", "outreach"],
    queryFn: extensionState,
    refetchInterval: 30_000,
    staleTime: 20_000,
  }).data;
}
