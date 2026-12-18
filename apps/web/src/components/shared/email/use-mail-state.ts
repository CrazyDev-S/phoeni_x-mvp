"use client";

import { useQuery } from "@tanstack/react-query";

import { mailState } from "@/lib/extension-bridge";

/**
 * Whether the PhoeniX extension, which sends every email, runs in this browser,
 * and which webmail tabs it can send in. Undefined while it is asked.
 */
export function useMailState() {
  return useQuery({
    queryKey: ["extension", "mail"],
    queryFn: mailState,
    refetchInterval: 15_000,
    staleTime: 10_000,
  }).data;
}
