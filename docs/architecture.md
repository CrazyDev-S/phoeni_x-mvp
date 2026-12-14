# Architecture notes

Decisions that are cheap now and expensive later, with the reasoning attached.

## Two categories and the shared tools

The product has two ways of finding work - **Freelancing** (bidding on
Upwork) and **Remote** (resumes, applications, the browser extension) - and
tools that serve both: the calendar, job maintenance, Interview Assist. The
code is laid out the same way, on purpose:

- `app/remote/`, `app/freelancing/`, `app/shared/` hold each part's own
  engine code; `app/core`, `app/db`, `app/llm`, `app/worker`, `app/services`
  are the platform underneath.
- `app/api/v1/{remote,freelancing,shared}/` hold the routers, and
  `router.py` adds the prefix once, so the URL space says which part an
  endpoint belongs to: `/api/v1/remote/...`, `/api/v1/freelancing/...`,
  `/api/v1/shared/...`. Account-level routes (`/auth`, `/settings`,
  `/generations`) stay at the top.
- `apps/web/src/app/{remote,freelancing}/` and `components/{remote,freelancing,shared}/`
  mirror it. The primitives every page uses stay at the component root.

`models/` and `schemas/` stay flat: the schema builder needs one registry,
and a shared tool's table (a meeting) refers to both categories' tables.

The old root routes of the portal (`/resumes`, `/tailor`, `/applications`)
redirect to `/remote/...` rather than 404, because the extension deep-links
to the applications page.

## Two portals, one app

Freelancing and Remote are separate portals inside one Next.js app and one
login, not two apps: they share auth, the API client and the component kit.
`lib/portals.ts` is the registry, and `portalOf(pathname)` is the only way the
rest of the code learns which portal it is in.

- `AppShell` picks the chrome from the path: `PortalShell` (own sidebar and top
  bar) under `/freelancing` and `/remote`, a plain `HubShell` on `/` (the portal
  picker) and `/settings`, nothing on sign-in.
- Each portal has its own accent. Remote is the bare `:root` palette;
  Freelancing is `[data-portal="freelancing"]` in `globals.css`. A script in the
  root layout sets the attribute before first paint, and `AppShell` keeps it in
  step. It works on any element, which is how the picker shows each card in its
  own colour. Pages must use theme tokens (`bg-primary`, `bg-accent`), not
  hardcoded `orange-*` classes, or they will not follow the portal.
- Calendar, Job Maintenance and Interview Assist are written once, under
  `components/shared/`, and mounted at `/{portal}/calendar` etc. with a `portal`
  prop. The old root URLs redirect to `/remote/...`.
- The backend scopes them with a `category` query parameter
  (`remote` | `freelancing`) on `GET /shared/meetings`, `/meetings/upcoming`,
  `/meetings/next` and `GET /shared/maintained-jobs`. A meeting's portal follows
  its owner (stage means Remote, track means Freelancing, maintained job means
  that job's `category`). A maintained job's `category` comes from its link, or
  from the portal it was added in when it has none.

## A meeting has exactly one of three owners

A meeting used to belong to an interview stage or a maintained job, enforced
by `num_nonnulls(stage_id, maintained_job_id) = 1`. A client call about an
Upwork bid is the third case, so `freelance_track_id` joined the check. The
calendar, the next-call banner and the extension's badge all read
`describe_meetings`, which names the owner in one extra query per kind, so a
bid's call shows up everywhere an interview does without any surface knowing
a new kind exists.

## Schema upgrades for existing tables

`create_all` only ever adds whole tables. Adding that third column and
replacing the check constraint on a table with rows in it therefore lives in
`UPGRADES` in `app/db/schema.py`, as SQL that is safe to run again
(`ADD COLUMN IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` then `ADD`). A plain
`python -m app.db.schema` brings an older database up to date without a reset.
It is a list, newest last, and the alternative - Alembic - is still open once
the schema stops moving.

## Freelancing: one shared list, filled by the extension

Upwork jobs used to come from a search provider - an Apify actor, or Upwork's
own API - into a 24-hour snapshot per user, with a pluggable source, cursors,
pending runs and per-search billing around it. That whole layer is gone. The
extension registers every posting its users see on Upwork into
`freelance_jobs`, one row per Upwork job id, and the job view is a plain query
over that table: instant, free, and the same list for everyone.

- **The key is Upwork's.** `upwork_id` is the 21-digit id after `~` in every
  job URL, unique. A batch is registered with `INSERT ... ON CONFLICT DO
  NOTHING`, then the rows are locked in key order and merged, so simultaneous
  captures of one posting by different people make one row, with no
  check-then-insert race and no deadlock between batches.
- **Shared rows, private marks.** Read, focus and hidden live in
  `freelance_job_marks` per `(user, job)`; tracks and proposals were per user
  already. Hiding a posting hides it for you, not the team; deleting takes it
  out of everyone's list (a soft delete, so no one's proposals go with it).
- **The extension harvests; the server reads.** The extension knows where a
  posting is on the page and lifts it as shown - visible text, `data-test`
  labels, the description and skill tokens. Upwork's wording is read in one
  file, `app/freelancing/capture.py`, and the raw capture is kept under
  `raw`, so a change to Upwork's pages is a backend fix and old captures can
  be re-read, rather than an extension release.
- **A list left open stays fresh.** A search or feed tab is refreshed
  every 5 minutes, as with F5, and the page that comes back is harvested like
  any other, so new postings arrive without anyone reloading. Never while
  someone is using the tab, and pausing stops it.
- **Nothing about the viewer reaches the row.** A posting's page also shows
  the viewer's own state ("Available Connects"); those lines are dropped
  before storing, because every user reads the row. The extension reads only
  the job-browsing pages, never proposals, messages or contracts.

## Writers run the user's prompts verbatim

The profile writer and the proposal writer each load the user's own prompt
(`backend/prompts/profile_architect_v3.md`; the proposal writer runs
`proposal_generator_v2.md`, which Claude wrote on 2026-11-25 at the user's
request from their v1 prompt, follow-up brief and example letter) as a
byte-frozen system block, followed by a frozen `CONTRACT` that adapts its
chat-style turn-taking to an editor where each instruction writes one
numbered version. The prompt is the user's to tune, so behaviour changes go
in the contract, never in the prompt file. The proposal contract also holds
the letter to the freelancer's real work: a client hires on it, so the
writer never invents a past project, and where nothing real fits it writes a
plan for the client's build and asks for the real project. Both run through
the same generation queue and event stream as a resume, so the portal
follows them with the same hook and progress card.

## The generator prompt is a specification, not a hint

`backend/prompts/resume_generator_v1.md` ships verbatim. An output contract is
appended to it (inside the same frozen string, so it costs nothing extra) that
replaces its 4-block text output with: a JSON ledger, the resume as Resume Markdown
markdown, and a JSON flags report - delivered across three turns.

**Why three turns rather than one call.** A single call asking for all four
blocks would have the model write the resume and "12/12 PASS" in the same
breath, so the gate gates nothing. Splitting the turns lets real Python sit
between them: a parse gate, then a rule gate, each able to send one bounded
repair turn naming the exact failure.

**Why turns of one conversation rather than three calls.** Three independent
calls each re-pay the ~17k-token prefix. Turns share a growing cached prefix.

**Stages around the conversation.** A resume built from the candidate's own
history runs as four stages:

1. **Criteria** (own prompt, `CRITERIA_SYSTEM`): the posting read once into
   `JobCriteria` - core stack, keyword plan, essential experience, required
   years, education. Platform and application text (Upwork, proposals,
   Connects, budget, boilerplate) is left out by the prompt, and
   `orchestration/staging.py` strips any marketplace name that gets through.
   The posting goes no further; later stages see only the criteria.
2. **Scenario**: turn 1 of the conversation, built from the criteria.
3. **Research**, two calls at once, each with its own prompt: the employers
   and the education the history names, profiled and checked (with web
   search when research is on). Research never adds or replaces an employer
   or a school; code drops anything the history does not state. A failed
   research call leaves the compile without it rather than failing the run.
4. **Compile**: turn 2, the resume with every timeframe committed, then the
   repair loop and the prep turn as before.

The criteria and the research are saved inside the ledger (`criteria`,
`research`). Tailoring starts with the same criteria stage. A constructed
scenario (no work history) is still one conversation.

**BLOCK 3 is computed, not asked for.** Keyword coverage counts and
percentages are derived in `orchestration/ats_report.py` from the keyword
plan - the criteria's when there are any - plus the parsed resume, so the
report can never disagree with the document it describes.

## Markdown is canonical, so the dialect is strict

Storing markdown means the exporter has to read it back. That is only safe
against one unambiguous grammar - see `docs/resume-markdown.md`. The round-trip
property (`parse -> render -> parse` is a fixed point) is asserted in
`tests/test_resume_markdown.py` and is what makes editing in the portal non-destructive.

Validation runs on the parsed AST, not with regexes over prose. That is what
makes rules like "tenure arithmetic agrees with the claimed years" tractable at
all.

## Schema without migrations

`app/db/schema.py` creates the database from `Base.metadata`. Two things cannot
come from the models and are stated explicitly there: the `citext` extension
behind the case-insensitive email column, and the `all_resumes` view.

`--reset` drops the native enum types as well as the tables. `metadata.drop_all`
leaves enum types behind, and the next `create_all` then fails with "type
already exists" — which is the usual way this approach bites people.

## Time

Six rules; follow all six and the EST/EDT bug cannot occur.

1. `timestamptz` everywhere, never `timestamp`.
2. Never store "EST"/"EDT" - they are renderings. `AT TIME ZONE 'EST'` is a
   fixed -05:00 offset and shifts every meeting by an hour for eight months a
   year. The IANA zone lives in a `display_tz` column.
3. The connection is pinned to UTC.
4. Python datetimes are always tz-aware; `app_today()` reads the display zone,
   not the server's locale.
5. The API speaks local wall-clock plus a zone, and derives the instant.
6. Recurrence expands over local wall-clock, then converts.

`timestamptz AT TIME ZONE` is STABLE, not IMMUTABLE, so it cannot appear in an
index expression - local day bounds are computed in Python and queried as a
btree range.

## The extension inverts the usual advice

All long-running backend I/O lives in the **side panel document**, not the
service worker. MV3 workers are evicted after ~30s idle; a tailoring run takes
60-180s. The panel is a normal long-lived page context, and
`URL.createObjectURL` (needed for the `.docx` download) does not exist in a
worker at all. What the worker does fetch is short and has to work with the
panel closed: the next-call badge, and Upwork capture - one POST per page
change, finished well inside a worker's lifetime. The one exception is the
proposal writer on Upwork's watch card: a content script can't reach the API
itself, so the worker relays its calls (`lib/api-relay.ts`), each over its
own port that pings while the call is out. The writing runs as a server-side
generation that the card polls, so only a regenerated answer is a slow call.

Related choices:

- **Real `host_permissions`, not `activeTab`.** `activeTab` grants the main
  frame origin only, so it cannot read a Greenhouse or Lever form inside an
  iframe - which is most application forms.
- **Static content scripts on upwork.com only.** Upwork capture
  (`upwork.content.ts`) and the client-watch card (`upwork-watch.content/`)
  have to run while people browse, panel open or not, so they are declared
  for `www.upwork.com` and nowhere else. Everything else goes through
  `executeScript` on demand, which is also the panel-to-page RPC.
- **Panel scoped to the window, not the tab**, because it carries a calendar
  and a banner that should survive tab switches.
- **`sidePanel.open()` only from `action.onClicked`** - the user gesture does
  not survive a `runtime.sendMessage` round trip.
- **Zero `web_accessible_resources`**, so sites probing for known extension IDs
  find nothing.
- **Frames are addressed by Chrome's frame id.** Field ids are
  `f<frameId>:<index>`, and scan and fill each target one frame. Every frame
  used to scan itself as `f0`, so a form inside an iframe (Greenhouse's embed)
  was filled against the wrong frame and nothing in it filled.

## Many postings at once

The Apply tab lists every open tab. Selected tabs tailor side by side, and the
worker runs `WORKER_CONCURRENCY` generations at once (default 3); with one at a
time, the fifth tab waited out four full runs.

Each posting's resume is a **job link** (`job_links`), keyed by a normalised
URL (`services/job_links.py:job_key`): scheme, `www.`, fragment, tracking
parameters and an `/application` or `/apply` suffix are dropped, so a posting
and its application form share one link. A link names either a tailored resume
or a base resume used as it is, and records the latest tailoring run. The
worker attaches a finished run to every link naming it, so a run survives the
panel closing, and reopening the panel picks its progress back up. A tab with
no link still shows a resume tailored from the same URL.

Tailoring in the panel does not save the resume. It is kept, so the panel can
download it and fill the form with it, but the resume lists (`GET
/tailored-resumes`, which the portal's library and dashboard read) leave it
out until **Save & track** registers it as an application. Resumes tailored in
the portal are always listed: the portal has no separate save step.

A failed generation releases its idempotency key. Reusing it made the same
request fail forever, handing back the old error on every retry.

## Filling forms

Framework-controlled inputs swallow `el.value = x`. The working technique is
the native prototype setter plus clearing React's value tracker, then
dispatching `input`/`change` with `bubbles` **and** `composed` - without
`composed`, an event raised inside a shadow root never reaches a framework
listening at the app root.

Fills run sequentially with a ~90ms gap. Parallel fills break cascading
dependents (country -> state -> city) and trip rate-limited validators.

Verification is two-phase, at t+150ms and t+1000ms: a value present at the
first read and gone at the second was reverted by the app, which is the classic
controlled-input failure and is reported as such rather than as success.

**Never auto-answered:** sponsorship, work authorization, disability, veteran
status, race/ethnicity, criminal history, salary expectation. These return
`needs_user_input` with the label surfaced. The patterns match whole words:
without boundaries "corporate" read as a pay rate and "Essex" as a question
about sex.

**Answers come from the resume before the model.** Contact fields (name,
email, phone, links, location, current role, total years) are matched by
autocomplete token, input type and label, and answered straight from the
linked resume, with the autofill profile on top. Only what is left goes to the
fast tier, with thinking off: it shares the output budget there and could cut
the JSON off. The reply is read even when fenced. A reply that cannot be read,
or a missing key, leaves those fields to the user and is never cached; the
cache key covers the resume, profile and posting as well as the form's shape.

**Resume uploads.** A file input labelled as a resume gets the linked resume's
`.docx`, attached through a `DataTransfer` FileList and a change event. It
counts as filled only when the file name shows on the page (or a visible native
input still holds it); otherwise it is reported as unconfirmed, for the user to
check. Cover letters, PDF-only uploads and Ashby's "autofill from resume"
input, which would re-parse the file over the fields just filled, are left to
the user.

## Web search runs on the low-cost model

Every call whose job is searching the web runs on the provider's `search` tier
(`DEFAULT_TIERS` in `app/llm/catalog.py`): Claude Haiku 5.5 on Anthropic, GPT-6
Luna on OpenAI. That covers resume analyse, discover and research stages, and
the related-portfolio finder and Outreach's company research
(`docs/outreach.md`). The tier has no Settings field; it follows the
user's provider. Writing turns that merely carry the tool (tailoring, editing,
import) keep their own model, because the writing is the expensive part to get
wrong. The tool comes from one helper, `app/llm/search.web_search_tools`, in
Anthropic's shape; the OpenAI adapter maps it to `{"type": "web_search"}` with
`max_uses` as `max_tool_calls`.

## Honest limits

- Closed shadow roots are out of scope; they would need a MAIN-world
  `attachShadow` patch and a permanent content script.
- A resume upload is attached, but a widget that uploads the file and clears
  its input without showing the name gives no signal, so it is reported as
  unconfirmed rather than filled. Drop zones with no file input are not reached.
- LinkedIn Easy Apply is deliberately not auto-filled.
- OpenAI pricing is not in this project's authoritative reference, so cost for
  that provider is reported as unknown rather than guessed.

## Measured behaviour of a real generation

Numbers from an actual run on the heavy tier, because the estimates in the
original plan were optimistic by roughly 5x:

| Turn | Wall clock | Output tokens |
|---|---|---|
| scenario | 5-8 min | up to 24k, mostly reasoning |
| draft (+2 repairs) | ~2 min | 4.2k / 2.5k / 2.8k |
| flags | ~2 min | 5.5k |
| **total** | **~10 min, ~$1.70** | |

Four things follow from that, all of them now in the code:

- **Thinking tokens count toward the output budget.** The scenario turn
  truncated at a 24k cap with the reasoning alone, and a truncated reply is a
  broken one - the JSON stops mid-token. `max_tokens` is now 64k there, and
  `stop_reason == "max_tokens"` is retried once with double the budget rather
  than silently accepted.
- **The prompt cache TTL has to be 1h, not the 5m default.** A single turn can
  outlast a five-minute entry, so the prefix expired mid-job and was re-written
  at 1.25x instead of read at 0.1x - paying the write twice and the read never.
- **Progress must be committed as it happens.** The worker holds one
  transaction for the whole job, so events written there stay invisible until
  it finishes. `emit_now` uses its own transaction, and doubles as the
  heartbeat that tells a slow job from a dead one.
- **A single phase can run for minutes.** Turns are streamed and reasoning is
  forwarded (coalesced, every 3s), or the percentage sits still long enough to
  read as a hang.

## Naming

Names are spelled out. The rule is that a reader who has never seen the file
should not have to decode anything:

- No abbreviations in identifiers, columns or API fields:
  `content_markdown` not `content_md`, `job_description_hash` not `jd_hash`,
  `years_required` not `yoe_required`, `recurrence_rule` not `rrule`,
  `search_vector` not `tsv`, `display_timezone` not `display_tz`.
- **No "CRM".** The resume format is Resume Markdown. In a product about job
  applications, "CRM" reads as Customer Relationship Management.
- Standard terms stay as they are, because expanding them would be *less*
  clear: ATS, LLM, UTC, DST, URL, ID, API, HTTP, JWT, OXML, DOCX, UUID.
- Third-party names are never "corrected": `date-fns-tz`, `dateutil.rrule`, and
  dateutil's `dtstart=` keyword are their APIs, not ours.
- No `__init__.py`. Packages are namespace packages, and the one file that did
  real work is now `app/models/registry.py`, named for what it does.

The single exception is the constraint prefixes in `app/db/base.py`
(`fk_`, `pk_`, `ix_`, `uq_`, `ck_`). PostgreSQL truncates identifiers at 63
characters and the longest foreign key here already reaches 60; spelling them
out would truncate and risk two constraints colliding on one name. The comment
in that file says so, and expands each prefix in words.
