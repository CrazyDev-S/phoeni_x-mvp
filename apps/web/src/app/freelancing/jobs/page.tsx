"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, BookmarkPlus, CheckCheck, ExternalLink, Inbox, Puzzle, RotateCcw, SearchX, Star, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty-state";
import { ErrorAlert } from "@/components/error-alert";
import { ActiveFilters } from "@/components/freelancing/active-filters";
import { useJobDelete } from "@/components/freelancing/job-actions";
import { JobFilters } from "@/components/freelancing/job-filters";
import { JobList } from "@/components/freelancing/job-list";
import { JobPanel, useDocked } from "@/components/freelancing/job-panel";
import { JobToolbar } from "@/components/freelancing/job-toolbar";
import { UpworkRefresh } from "@/components/freelancing/upwork-refresh";
import { FormField } from "@/components/form-field";
import { PageHero } from "@/components/page-hero";
import { PAGE_SIZES, pageCount, Pager } from "@/components/pager";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { ChipCount } from "@/components/ui/chip";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UpworkLink } from "@/components/upwork-browser/open-upwork";
import { JobTabs } from "@/components/upwork-browser/workspace";
import { useDebounced } from "@/hooks/use-debounced";
import { request } from "@/lib/api";
import {
  EMPTY_FILTER,
  fromSavedParams,
  invalidateFreelancing,
  isFiltered,
  toFilterBody,
  type JobCard,
  type JobFilter,
  type JobPage,
  type Page,
  type SavedSearch,
} from "@/lib/freelancing";
import { cn } from "@/lib/utils";

type Tab = "all" | "focused";

// The shared list grows while people browse Upwork; this is how often it is re-read.
const REFRESH_MS = 60_000;
// The filter survives leaving Jobs and coming back. Session only.
// The page does not: the list is newest first and grows all day, so a kept page
// number shows other jobs by the time it is restored, and hides the newest ones.
// Jobs always opens on page 1, in the browser and the desktop app alike.
const FILTER_KEY = "phoenix.jobs.filter";
// How many rows a page holds is a lasting preference.
const PAGE_SIZE_KEY = "phoenix.jobs.page-size";

function read<T>(storage: () => Storage, key: string, parse: (raw: string) => T, fallback: T): T {
  try {
    const raw = storage().getItem(key);
    return raw ? parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(storage: () => Storage, key: string, value: unknown) {
  try {
    storage().setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  } catch {
    // Storage blocked: everything still works, it is just not kept.
  }
}

const session = () => sessionStorage;
const local = () => localStorage;

export default function JobsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      {/* In the desktop app the list is the first tab, Upwork pages open beside it. */}
      <JobTabs>
        <Jobs />
      </JobTabs>
    </Suspense>
  );
}

function Jobs() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const docked = useDocked();
  const deleteJob = useJobDelete();
  const tab: Tab = searchParams.get("tab") === "focused" ? "focused" : "all";
  const selectedId = searchParams.get("job");

  const [filter, setFilterState] = useState<JobFilter>(EMPTY_FILTER);
  const [page, setPage] = useState(1);
  const [focusedPage, setFocusedPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [restored, setRestored] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveName, setSaveName] = useState("");

  useEffect(() => {
    setFilterState(read(session, FILTER_KEY, (raw) => ({ ...EMPTY_FILTER, ...(JSON.parse(raw) as Partial<JobFilter>) }), EMPTY_FILTER));
    setPageSize(read(local, PAGE_SIZE_KEY, (raw) => (PAGE_SIZES as readonly number[]).includes(Number(raw)) ? Number(raw) : 50, 50));
    setRestored(true);
  }, []);
  useEffect(() => {
    if (restored) write(session, FILTER_KEY, filter);
  }, [filter, restored]);

  // A new filter is a new list: it starts on its first page.
  const setFilter = (next: JobFilter) => {
    setFilterState(next);
    setPage(1);
  };

  // Typing settles before the list is asked; picks and toggles barely wait.
  const asked = useDebounced(filter, 250);
  const body = toFilterBody(asked);

  // Page 1 is the live list. The pages past it show the list as page 1 last read
  // it, so postings captured meanwhile don't push rows from page to page.
  const [asOf, setAsOf] = useState<string | null>(null);
  const anchor = page > 1 ? asOf : null;

  const list = useQuery({
    queryKey: ["freelancing", "jobs", "list", body, page, pageSize, anchor],
    queryFn: () =>
      request<JobPage>("/api/v1/freelancing/jobs/search", {
        method: "POST",
        body: JSON.stringify({ ...body, limit: pageSize, offset: (page - 1) * pageSize, captured_before: anchor ?? undefined }),
      }),
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
    enabled: restored && tab === "all",
  });
  const firstPageAsOf = list.data?.offset === 0 && !list.isPlaceholderData ? list.data.as_of : null;
  useEffect(() => {
    if (firstPageAsOf) setAsOf(firstPageAsOf);
  }, [firstPageAsOf]);
  const focused = useQuery({
    queryKey: ["freelancing", "jobs", "focused", focusedPage, pageSize],
    queryFn: () =>
      request<Page<JobCard>>(
        `/api/v1/freelancing/jobs?focused=true&limit=${pageSize}&offset=${(focusedPage - 1) * pageSize}`,
      ),
    placeholderData: keepPreviousData,
    enabled: restored,
  });
  const saved = useQuery({
    queryKey: ["freelancing", "jobs", "saved-searches"],
    queryFn: () => request<SavedSearch[]>("/api/v1/freelancing/jobs/saved-searches"),
  });

  const saveSearch = useMutation({
    mutationFn: () =>
      request<SavedSearch>("/api/v1/freelancing/jobs/saved-searches", {
        method: "PUT",
        body: JSON.stringify({ name: saveName.trim(), params: toFilterBody(filter) }),
      }),
    onSuccess: (row) => {
      setSaving(false);
      setSaveName("");
      toast.success(`Saved “${row.name}”`);
      queryClient.invalidateQueries({ queryKey: ["freelancing", "jobs", "saved-searches"] });
    },
  });
  const deleteSaved = useMutation({
    mutationFn: (id: string) => request(`/api/v1/freelancing/jobs/saved-searches/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["freelancing", "jobs", "saved-searches"] }),
  });
  const readAll = useMutation({
    mutationFn: () =>
      request<{ read: number }>("/api/v1/freelancing/jobs/read-all", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: ({ read: count }) => {
      toast.success(count ? `Marked ${count.toLocaleString()} ${count === 1 ? "job" : "jobs"} read` : "Nothing unread here");
      queryClient.invalidateQueries({ queryKey: ["freelancing", "jobs"] });
    },
  });

  // The tab on screen, as one shape: its rows, its page, and how to turn it.
  const view =
    tab === "all"
      ? { rows: list.data?.items ?? [], total: list.data?.total ?? 0, page, setPage, query: list }
      : { rows: focused.data?.items ?? [], total: focused.data?.total ?? 0, page: focusedPage, setPage: setFocusedPage, query: focused };
  const pages = pageCount(view.total, pageSize);
  const unread = list.data?.unread ?? 0;
  const filtered = isFiltered(filter);
  const refresh = () => invalidateFreelancing(queryClient);

  // A list that shrank under the page it was on (deletes, a teammate's hides) lands on its new last page.
  const { setPage: turnTo } = view;
  const settled = view.query.data && !view.query.isPlaceholderData;
  useEffect(() => {
    if (settled && view.page > pages) turnTo(pages);
  }, [settled, view.page, pages, turnTo]);

  // --- the open posting -------------------------------------------------------------

  const select = useCallback(
    (id: string | null) => {
      // The address carries it, so a link can open it and a reload keeps it.
      const params = new URLSearchParams(window.location.search);
      if (id) params.set("job", id);
      else params.delete("job");
      const query = params.toString();
      window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
    },
    [pathname],
  );

  const index = view.rows.findIndex((row) => row.id === selectedId);
  // Where the open posting last sat. Read under "Unread only", or hidden, it
  // leaves the list - and its old place then holds the one after it.
  const [seen, setSeen] = useState<{ id: string; index: number } | null>(null);
  if (selectedId && index >= 0 && (seen?.id !== selectedId || seen.index !== index)) {
    setSeen({ id: selectedId, index });
  }
  const neighbour = (direction: 1 | -1): JobCard | undefined => {
    if (index >= 0) return view.rows[index + direction];
    const was = seen?.id === selectedId ? seen.index : null;
    if (was === null) return direction > 0 ? view.rows[0] : undefined;
    return view.rows[direction > 0 ? was : was - 1];
  };

  // Walking off either end of a page turns it and opens the job at the edge it arrived at.
  const [edge, setEdge] = useState<"first" | "last" | null>(null);
  const step = (direction: 1 | -1) => {
    const next = neighbour(direction);
    if (next) return select(next.id);
    if (direction > 0 && view.page < pages) {
      setEdge("first");
      view.setPage(view.page + 1);
    } else if (direction < 0 && view.page > 1) {
      setEdge("last");
      view.setPage(view.page - 1);
    }
  };
  const arrived = edge && settled ? (edge === "first" ? view.rows[0] : view.rows.at(-1)) : undefined;
  useEffect(() => {
    if (!arrived) return;
    select(arrived.id);
    setEdge(null);
  }, [arrived, select]);

  // Keep the open row in sight as J and K walk past the fold.
  useEffect(() => {
    if (selectedId) document.querySelector(`[data-job-row="${selectedId}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedId]);

  const remove = (job: JobCard) => {
    if (job.id === selectedId) select((neighbour(1) ?? neighbour(-1))?.id ?? null);
    deleteJob(job);
  };

  const turnPage = (next: number) => {
    view.setPage(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const resize = (size: number) => {
    // Keep the first row on screen where it was in the new paging.
    view.setPage(Math.floor(((view.page - 1) * pageSize) / size) + 1);
    setPageSize(size);
    write(local, PAGE_SIZE_KEY, String(size));
  };

  const open = Boolean(selectedId);
  const pager = (
    <Pager
      page={view.page}
      pageSize={pageSize}
      total={view.total}
      busy={view.query.isFetching}
      onPage={turnPage}
      onPageSize={resize}
    />
  );
  const listProps = {
    selectedId,
    compact: open && docked,
    onOpen: (job: JobCard) => select(job.id === selectedId ? null : job.id),
    onChange: refresh,
    onHidden: refresh,
    onDelete: remove,
  };

  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1 space-y-3">
        <PageHero
          title="Jobs"
          actions={
            <Tabs
              value={tab}
              onValueChange={(value) =>
                router.replace(value === "focused" ? "/freelancing/jobs?tab=focused" : "/freelancing/jobs", { scroll: false })
              }
            >
              <TabsList>
                <TabsTrigger value="all">All jobs</TabsTrigger>
                <TabsTrigger value="focused" className="gap-1.5">
                  <Star className="size-3.5" />
                  Focused
                  {(focused.data?.total ?? 0) > 0 && <ChipCount className="bg-foreground/10">{focused.data?.total}</ChipCount>}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          }
        />

        {tab === "focused" ? (
          !focused.data ? (
            <ListSkeleton />
          ) : !view.rows.length ? (
            <Panel>
              <EmptyState icon={<Star />} title="Nothing focused yet. Star a posting to track it." />
            </Panel>
          ) : (
            <>
              <JobList jobs={view.rows} {...listProps} />
              {pager}
            </>
          )
        ) : (
          <>
            <JobToolbar value={filter} onChange={setFilter} onOpenFilters={() => setFiltersOpen(true)} />

            <div className="flex flex-wrap items-center gap-1.5">
              {(saved.data ?? []).map((s) => (
                <span key={s.id} className="bg-card inline-flex h-6 max-w-xs items-center rounded-md border pl-2 text-xs font-medium">
                  <button
                    type="button"
                    className="inline-flex min-w-0 items-center gap-1 hover:underline"
                    title={s.name}
                    onClick={() => setFilter(fromSavedParams(s.params))}
                  >
                    <Bookmark className="text-brand-ink size-3 shrink-0" />
                    <span className="truncate">{s.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete saved search ${s.name}`}
                    className="text-muted-foreground hover:text-foreground grid size-6 shrink-0 place-items-center"
                    onClick={() => deleteSaved.mutate(s.id)}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              <Button size="xs" variant="outline" onClick={() => setSaving(true)} disabled={!filtered}>
                <BookmarkPlus />
                Save search
              </Button>
              <ActiveFilters value={filter} onChange={setFilter} />
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                {list.data && (
                  <>
                    <button
                      type="button"
                      aria-pressed={filter.unread_only}
                      title={filter.unread_only ? "Show read jobs too" : "Show only jobs you have not opened"}
                      onClick={() => setFilter({ ...filter, unread_only: !filter.unread_only })}
                      className={cn(
                        "inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs font-medium tabular-nums transition-all active:scale-95",
                        filter.unread_only
                          ? "border-brand/40 bg-brand-soft text-brand-ink"
                          : "bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span className={cn("size-1.5 rounded-full transition-colors", unread ? "bg-brand" : "bg-muted-foreground/40")} />
                      {unread.toLocaleString()} unread
                    </button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!unread || readAll.isPending}
                      onClick={() => readAll.mutate()}
                      title="Every job this filter matches, on every page"
                    >
                      <CheckCheck />
                      Mark all read
                    </Button>
                    <Pager compact page={page} pageSize={pageSize} total={view.total} busy={list.isFetching} onPage={turnPage} />
                  </>
                )}
                <UpworkRefresh onRefresh={() => list.refetch()} />
              </div>
            </div>

            {list.error && <ErrorAlert title="Could not load jobs">{(list.error as Error).message}</ErrorAlert>}

            {!list.data ? (
              <ListSkeleton />
            ) : !view.rows.length ? (
              <Panel>
                {filter.unread_only ? (
                  <EmptyState
                    icon={<Inbox />}
                    title="All caught up. Nothing unread here."
                    action={
                      <Button size="sm" variant="outline" onClick={() => setFilter({ ...filter, unread_only: false })}>
                        Show read jobs too
                      </Button>
                    }
                  />
                ) : filtered ? (
                  <EmptyState
                    icon={<SearchX />}
                    title="Nothing matches. Loosen a filter."
                    action={
                      <Button size="sm" variant="outline" onClick={() => setFilter(EMPTY_FILTER)}>
                        <RotateCcw />
                        Reset filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    icon={<Puzzle />}
                    title="No Upwork jobs yet"
                    description="Browse Upwork with the PhoeniX extension on. Every posting you scroll past or open lands here, for the whole team."
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button asChild size="sm" variant="brand">
                          <Link href="/settings?tab=extension">
                            <Puzzle />
                            Get the extension
                          </Link>
                        </Button>
                        <Button asChild size="sm" variant="outline">
                          <UpworkLink href="https://www.upwork.com/nx/find-work/">
                            <ExternalLink />
                            Open Upwork
                          </UpworkLink>
                        </Button>
                      </div>
                    }
                  />
                )}
              </Panel>
            ) : (
              <>
                <JobList jobs={view.rows} {...listProps} />
                {pager}
              </>
            )}
          </>
        )}
      </div>

      {selectedId && (
        <JobPanel
          jobId={selectedId}
          card={index >= 0 ? view.rows[index] : undefined}
          position={index >= 0 ? { index: (view.page - 1) * pageSize + index + 1, total: view.total } : undefined}
          canPrev={Boolean(neighbour(-1)) || view.page > 1}
          canNext={Boolean(neighbour(1)) || view.page < pages}
          onStep={step}
          onClose={() => select(null)}
          onDelete={remove}
        />
      )}

      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
        <SheetContent
          className="data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:rounded-none data-[side=right]:sm:max-w-md"
          aria-describedby={undefined}
        >
          <SheetHeader className="border-b py-3">
            <SheetTitle>Filters</SheetTitle>
          </SheetHeader>
          <div className="scroll-soft min-h-0 flex-1 overflow-y-auto px-4">
            <JobFilters value={filter} onChange={setFilter} />
          </div>
          <SheetFooter className="mt-0 flex-row justify-between border-t py-3">
            <Button variant="ghost" onClick={() => setFilter({ ...EMPTY_FILTER, query: filter.query })}>
              <RotateCcw />
              Reset all
            </Button>
            <Button variant="brand" onClick={() => setFiltersOpen(false)}>
              Show {(list.data?.total ?? 0).toLocaleString()} {list.data?.total === 1 ? "job" : "jobs"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Dialog open={saving} onOpenChange={(next) => !next && setSaving(false)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Save this search</DialogTitle>
          </DialogHeader>
          <FormField label="Name">
            {(control) => (
              <Input {...control} value={saveName} autoFocus placeholder="FastAPI, hourly, verified" onChange={(e) => setSaveName(e.target.value)} />
            )}
          </FormField>
          {saveSearch.error && <ErrorAlert>{(saveSearch.error as Error).message}</ErrorAlert>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaving(false)}>
              Cancel
            </Button>
            <Button disabled={!saveName.trim() || saveSearch.isPending} onClick={() => saveSearch.mutate()}>
              {saveSearch.isPending && <Spinner />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ListSkeleton() {
  return (
    <Panel className="divide-y">
      {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
        <div key={i} className="flex h-11 items-center px-3">
          <Skeleton className="h-4 w-1/2" />
        </div>
      ))}
    </Panel>
  );
}
