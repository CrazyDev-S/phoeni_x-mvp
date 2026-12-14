"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Fragment, type ReactNode, Suspense } from "react";

import { Skeleton } from "@/components/ui/skeleton";

/** A page about one record, named by `?id=` (see `lib/routes`). */
export function RecordPage({ children }: { children: (id: string) => ReactNode }) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <ById>{children}</ById>
    </Suspense>
  );
}

function ById({ children }: { children: (id: string) => ReactNode }) {
  const id = useSearchParams().get("id");
  if (!id) notFound();
  // Keyed, so going from one record to another starts clean instead of
  // carrying the first one's unsaved draft into the second.
  return <Fragment key={id}>{children(id)}</Fragment>;
}
