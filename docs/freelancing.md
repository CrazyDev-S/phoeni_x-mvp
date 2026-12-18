# Freelancing: the shared Upwork job list, tracking and proposals

How Upwork jobs reach the product, what it stores, and where the proposal
generator plugs in. There is no job-search provider: the browser extension
registers every Upwork posting its users see into **one list shared by
everyone**, keyed by Upwork's own job id, and the job view reads that list.

## How a posting gets in

The extension reads Upwork pages as people browse them, and only the
job-browsing pages (search, the find-work feeds, saved jobs, a job's own
page). Proposals, messages, contracts and account pages are never read. It
reads what is on screen; the one thing it does to a page is refresh a list
left open every 5 minutes (below), as the user would with F5.

| Piece | File | Does |
|---|---|---|
| Harvester | `packages/upwork-page/src/listings.ts` (shared with the desktop app) | Finds each posting on the page and lifts it as it is shown |
| Content script | `apps/extension/src/entrypoints/upwork.content.ts` | Runs on `www.upwork.com`, panel open or not; re-reads when the page changes, and refreshes a list left open every 5 min |
| Background | `apps/extension/src/lib/upwork-capture.ts` | Posts captures to the API; keeps today's tally and what each tab holds |
| Panel | `apps/extension/src/entrypoints/sidepanel/tabs/Upwork.tsx` | Collecting / paused, this page's postings, the next check, today's count, recent captures |

**Where a posting is.** A posting is its id: the 21 digits after `~` in
every address Upwork gives it (`/jobs/Title_~022124710128118594570/?referrer…`
is `022124710128118594570`). Slug, query and page never enter into it, and a
link names a posting by its path alone - a freelancer profile's `?referrer`
can carry a job's address. `/freelancers/~01…` and other non-posting keys are
not ids.

A posting **open** in the tab - its own page or the slide-over a search or
feed opens (`/nx/search/jobs/details/~id`) - is one **detail**, and it is
sent alone: not the list behind a slide-over, the "similar jobs" rail, or the
client's other jobs. Both are the same to the panel and the client watch
(`openPosting` in `lib/upwork.ts`). With no posting open, a tile is the
largest block around a job link that holds links to that one job and no
other, which finds tiles in a search list or a feed without knowing how
either is built.

**What is sent.** Per posting: the job key, the link, the title, the
description, the skill tokens, every element Upwork names with
`data-test`/`data-qa`/`data-cy` (name -> visible text), and the block's
visible text line by line. The extension knows nothing of Upwork's wording;
the backend reads it (below). When Upwork changes its pages, the fix is a
server change, and every stored capture can be re-read.

**When.** A `MutationObserver` settles for 1.2 s (4 s at most) after the page
changes - a feed loading more, a search paging, a posting opening - then the
page is read again and only postings whose content changed are sent. "Posted 3
minutes ago" ticking over is not a change. A capture that was not saved
(paused, signed out, offline) is sent again on the next read. Upwork tabs open
when the extension installs get the content script injected.

**Refreshing a list left open.** A search or feed does not update itself, so
a tab left on one is refreshed - reloaded, exactly as with F5 - every 5
minutes (plus up to 30 s of jitter), and the page that comes back is read like
any other, so new postings appear on screen and in the shared list together.
Background tabs are read too, or a refresh nobody watches would be lost. A
refresh never lands on someone using the tab: there is none while a posting is
open over the list (a slide-over), and if the user clicked, typed or scrolled
in the last minute it waits until a minute after they stopped. A tab that
moves to another list waits a full interval; a job's own page is never
refreshed (the client watch covers it). Paused, or with no token, nothing is
refreshed. The page marks a refresh in `sessionStorage` before reloading, so
the page that comes back reports its first read as the refresh's result. The
panel counts down to the next refresh, says what the last one brought in, and
its button refreshes a list (or reads any other page) on demand.

`POST /api/v1/freelancing/jobs/capture` takes up to 100 captures
(`CaptureIn`) and answers which postings it created and which it refreshed.

## One row per posting

`freelance_jobs.upwork_id` is the posting's 21-digit id
(`022124710128118594570`), unique. Older extension builds send it with
Upwork's `~`, which the API drops. Registering a batch (`services/jobs.register`) is race-free by
construction:

1. `INSERT ... ON CONFLICT (upwork_id) DO NOTHING` makes every posting exist
   exactly once; what it returns is what this batch created.
2. The rows are selected `FOR UPDATE`, in key order (so two batches never
   deadlock), and each view captured is stored under `raw`.
3. Every column is re-derived from all the views `raw` holds.

So two people capturing the same posting at the same moment land on one row,
and a later tile never blanks out what only the detail page showed.
`captured_by_id` remembers who saw it first, `last_seen_at` when anyone last
saw it, `detail_captured_at` when anyone last had its own page open.

What one user does with a shared posting is theirs alone:
`freelance_job_marks` holds when they read it (opened it in the portal),
their focus (the star, a timestamp so the focused list has an order) and
hidden flag, one row per `(user, job)` while any is set. A posting is unread
for everyone until each of them opens it. Tracks and proposals were per user
already and point at the shared row.

Nothing is pruned automatically. Anyone can **delete** a posting from the
list for everyone: `deleted_at`/`deleted_by_id` on the shared row, never a
real `DELETE`, because that would cascade away teammates' proposals and
tracks. A deleted posting leaves every list but keeps updating from
captures and never comes back by itself; a track or proposal still opens it,
with a Restore. Hide is the per-user version.

## Reading Upwork's wording

`app/freelancing/capture.py` is the only place Upwork's vocabulary lives. A
posting is seen as a **tile**, a **detail**, and - while its client is watched
(see "Client watch and team alerts") - as the **store** Upwork renders the
page from. The columns take the most precise view first; a tile shows least.

Before reading terms, the detail's text is cut where the page starts on
other postings ("Similar jobs", "Other open jobs by this client", "Client's
recent history"), the description's own lines are removed (so "budget is
$500" in the text is never the posting's budget), and lines about the viewer
- "Available Connects: 140" - are never stored, because the row is shared.

| Read | From | Into |
|---|---|---|
| `Hourly: $40.00 - $70.00`, `$40.00 - $70.00 Hourly` | the earliest statement of pay | `job_type`, `hourly_min`, `hourly_max` |
| `Est. budget: $300`, `$300.00 Fixed-price` | the same; a type label may precede its figure | `job_type`, `budget_amount` |
| `Entry level` / `Intermediate` / `Expert` | | `experience_level` (`ENTRY_LEVEL`, ...) |
| `1 to 3 months`, `Less than 30 hrs/week` | | `duration_label`, `workload` |
| `Posted 2 hours ago` | the freshest reading, which is the most precise | `published_at` |
| `Proposals: 10 to 15` | the tier's top, so "at most 15" never admits a busier posting | `total_applicants`; the wording in `raw.extras.proposals_label` |
| `Only freelancers located in the U.S. may apply`, `U.S. only` | | `preferred_freelancer_location` |
| `Payment method verified`, `4.95 of 23 reviews`, `$52K total spent`, `30 hires`, `80% hire rate`, `45 jobs posted`, `$35.00 /hr avg hourly rate paid`, `Member since ...`, the country line and the city before the local time | the client part of the page | `client` |
| `You will be asked to answer the following questions...` and the list after it | | `raw.extras.screening_questions` |
| `Send a proposal for: 16 Connects` | | `raw.extras.connects_required`, which the proposal template bids |
| `Interviewing: 2`, `Invites sent: 5`, `Last viewed by client: 20 minutes ago` | | `raw.extras.activity` |

The title comes from the tile's link when there is one (Upwork renders it);
the description and skills from whichever view has more.

## Browsing the list

`POST /api/v1/freelancing/jobs/search` takes a `JobFilter` and answers a page
of `JobCard`s from the database: instant, free, and the same for every user
apart from their own marks, plus `unread`: how many of everything it matches
this user has not opened. The portal asks as you type (250 ms debounce) and
re-reads every minute, so postings teammates collect appear on their own.
It pages (25/50/100 rows); a new filter starts at page 1.

A row opens the posting in a panel beside the list (`?job=` in the address;
the old `/freelancing/jobs/{id}` redirects there). Opening reads it
(`POST /jobs/{id}/read`, `DELETE` to unread); J/K walk the list across
pages, U flips read, Esc closes. `POST /jobs/read-all` reads everything a
`JobFilter` matches, on every page.

The panel is where a posting is answered, start to end
(`components/freelancing/job-writer.tsx`, under the brief): **Proposal** and
**Email** switch the form, each keeping its own row. The first draft takes
Write as, an email's From and an optional lead; then the letter, an email's
subject and the screening answers are edited in place, revised by instruction
or saved by hand (**Save edits**; edits left unsaved are saved when the
posting or form changes). A cover letter goes by **Copy & apply on Upwork**
(the letter copied as plain text, Upwork's form opened beside the list) then
**Mark submitted**; an email by the **Send** panel below it (`EmailSend`),
or **Mark sent** when it went by hand. **Draft proposal** / **Draft email**
at the top scroll to it. The proposal page stays for every version and
Compare.

**Refresh** goes one step further: every Upwork search or feed open in the
user's browser is refreshed at once, the extension waits (30 s at most) for
what each reloaded page brings in, then the list is read again and a toast
says what came in (or why nothing could: no Upwork search open, collecting
paused, extension not connected). The page reaches the
extension through a relay the extension registers at runtime for the portal
URL in its Settings (`portal-bridge.content.ts`, `lib/portal-bridge.ts`;
both loopback names when it is local), so no other site can reach it and the
page needs no extension id. They exchange window messages - `upwork:check`,
answered `upwork:check:started` at once and `upwork:check:done` with the
tally - and a portal without the extension just re-reads the list.

| Filter | Meaning |
|---|---|
| `query` | every word, in the title, description or skills |
| `skills` | any of these skills, case-blind |
| `exclude_terms` | none of these words in the title or description |
| `job_type`, `experience_level` | |
| `hourly_rate_min` | hourly postings paying at least this; fixed-price ones are left alone |
| `budget_min` / `budget_max` | fixed-price budget; hourly ones are left alone |
| `posted_within_hours` | by Upwork's posting time, or when it was added if that was not shown |
| `verified_payment_only`, `client_min_spent`, `client_min_rating` | |
| `client_locations` / `exclude_client_locations` | country names or ISO codes |
| `proposals_max` | at most this many proposals so far |
| `open_to_country` | drops postings that only accept applicants from elsewhere |
| `hide_hidden` | the user's hidden postings stay out (default on) |
| `unread_only` | only postings this user has not opened |
| `sort` | `recency` (newest posted) or `captured` (newest added) |

`GET /api/v1/freelancing/jobs?focused=true` is the user's focused list.
Saved searches store a `JobFilter` by name, create-or-replace.

## Related portfolio

**Related portfolio** lists fifteen live products (websites, or App Store /
Google Play listings for a mobile job) that match the posting. It runs
`backend/prompts/portfolio_finder_v1.md`, the user's prompt kept verbatim,
with the posting's title, description and skills in place of
`[Job Posting description]`. `CONTRACT` in `app/freelancing/portfolio.py`
sets the delivery (JSON, seven spares beyond the fifteen) and says what a
match is. The prompt asks for the "type of development job", meaning the work
the freelancer delivers, not the client's business. The first real runs listed
the client's competitors: pressure-washing firms for a 3D-mascot job. So the
model now names the work first, in `match` ("websites with an animated 3D
mascot"), and searches for products that visibly have it. The client's industry
only ranks those. Both UIs show `match` with the list, so a list that drifts is
plain to see.

A model cannot promise "real and accessible" for small sites, so the search
runs with web search on the provider's low-cost search model (Haiku 5.5 or
GPT-6 Luna), and the server then checks the
links concurrently (the same public-address check as proposal research,
redirects followed by hand). Checks stop when the first fifteen live links in
match order are confirmed; the seven spares are checked only as needed. A link
that does not resolve or answers 404 is dropped; a bot wall (401/403/429/503)
counts as live.

The search takes a minute or two, so it runs on the worker as a `portfolio`
generation, never inside a request. `POST /api/v1/freelancing/jobs/{id}/portfolio`
queues it on the caller's AI key (or joins one already running for the
posting, a teammate's included, under the row lock) and returns the
`JobDetail`. The posting's `portfolio_search` then says it is running, and
who started it, until `portfolio` holds the new list. A failed search shows
its error only to whoever ran it. The list is stored on the shared row
(`freelance_jobs.portfolio`) with who found it, so every teammate sees it
without paying again. **Find again** replaces it. A capture never touches it.
The portal panel polls the posting every 3 s while a search runs.

In the extension the list lives on the **client watch card** on Upwork
(`upwork-watch.content/Portfolio.tsx`, under the client row). It is one row until
opened, then the links to tick, copy into Upwork's form, or open. The watch
reply (`WatchOut`) carries `portfolio` and `portfolio_search`, so the card
needs no call of its own. The background only sends the short start POST
(`watch:portfolio`), keeping the service worker to short requests. While a
search runs, the card beats every 4 s alongside its watch loop, never instead
of it.

Links can be ticked for the next draft, in the portal and on the card. The
portal's draft buttons show how many, and the writer under them cites them. Picks
on the card are kept in the extension's storage per posting
(`lib/portfolio.ts`), so the writer in the row below sees them as they change
and says "Uses N portfolio links" above its button, with **Clear**. Picks keep
the list's order and clear on **Find again**. How the writer may use them is
under "Writing a proposal".

## Who the client is

**Find the client** on the watch card (`upwork-watch.content/Client.tsx`,
under the counts) names the posting's client and collects every way to reach
them. On click the content script reads everything the page holds
(`harvestPage` in `packages/upwork-page/src/page-text.ts`): the text with its hidden parts
(clamped descriptions, collapsed sections, tooltips, alt text) and every link
that leaves Upwork, hidden ones included. On a search's slide-over it reads
only the slide-over. The background adds Upwork's whole store for the
posting (`readUpworkJob` with `everything`), which holds facts the page never
shows (company size and industry, timezone, past reviews), and sends both in
one `POST /api/v1/freelancing/jobs/{id}/client` (`watch:client`).

`app/freelancing/client_finder.py` turns that into one evidence document:
the page text, its outside links, any email addresses, and the store as
`path: value` lines with record ids dropped. It queues a `client_identity`
generation. The worker opens up to eight of the page's outside links,
including web addresses written in the text, and adds each page's title,
description, emails and the ways to reach on it to the evidence. Then the
search model (Haiku 5.5 or GPT-6 Luna) works the clues: names, product,
website, city and timezone, industry, and what freelancers wrote in past
reviews. It returns contacts: the person who posted, or, when only the
company can be named, its top people (founder, CEO, CTO, president,
chairman, managing director or owner), then the company itself. A company
that is only a lead still gets its leaders: the confidence speaks for the
company, and its leaders are its own. When the answer still names a company
and no person, a second, focused search (`client_leaders`, eight searches)
looks for who runs it: the register (Companies House for UK companies), the
About or Team page, its LinkedIn page, Crunchbase and the press, then each
person's own LinkedIn. A leader something names is kept even with no channel
yet: their name and the company's domain are enough for the email finder.
If that search fails, the lookup keeps what the first one found. Each
contact has **channels**: LinkedIn, email, WhatsApp, Telegram, phone,
Discord, a booking link, X, Instagram, Facebook, GitHub, YouTube, TikTok,
Skype, website.

`app/shared/channels.py` writes every channel one way, whether it came as a
link (`wa.me/…`, `t.me/…`, `tel:`, `discord.gg/…`, a Calendly page) or as a
handle or number the model read. Share buttons, posts and videos aren't
channels. Each channel is checked three ways, and `seen: true` means one of
them showed it:

1. The search results, the page and its linked pages.
2. The page the model names as its source, opened by the worker (search
   results reach the code only as addresses and titles, so a number read on
   an app store listing is confirmed here). LinkedIn, X, Instagram, Facebook
   and TikTok answer a bot with a login wall and are skipped.
3. Each website a search showed is read, its home page plus up to two contact
   or about pages. Its links, the accounts it declares its own (schema.org
   `sameAs`, its `twitter:site` handle), the numbers written with a country
   code and the emails at its own domain are added to the contact the site
   belongs to.

A channel none of them showed stays with `seen: false` and its chip is dashed
(**Unconfirmed** on hover). The answer (`person`, `company`, `summary`,
`confidence`, `clues`, `contacts`) is stored on the shared row
(`freelance_jobs.client_identity`). Running, joining a teammate's lookup,
errors and **Find again** work as for the related portfolio, and the watch
reply carries `client_identity` and `client_search`.

On the card (`upwork-watch.content/Reach.tsx`) the collapsed row shows which
kinds of channel there are as a stack of brand marks, plus their count. When
open, the card widens, and each contact lists its channels as chips: a click
opens the chat, profile or mail app, and each chip has its own copy. Copy in
the footer copies every contact as text.

**Find client** in the job list's panel (`components/freelancing/job-client.tsx`)
starts the same lookup from the portal, because only the posting's own page
holds what the finder reads:

- **In the desktop app,** `lib/upwork-browser/find-client.ts` brings the
  posting's tab forward. It waits until the tab's client watch has read the
  page, then sends the page and the store as above. The tab's side bar opens
  its Client row for it.
- **In a browser,** the portal opens the posting in a new tab and sends
  `upwork:client` to the extension. The background keeps that wish for three
  minutes (`findClientOnOpen`). The first page read of that posting gets
  `find: "client"` in its watch reply. The card then comes out of its pill,
  opens the Client row and runs the finder. Without the extension, a toast
  says to click **Find the client** on the card.

Once found, the button shows the client's name and opens the same contacts
under the action row.

### Their email

Each person with a LinkedIn profile, or with a full name when the client
finder knows the company's email domain (`client_identity.domain`), has a mail
button (`upwork-watch.content/Emails.tsx`). It calls
`POST /api/v1/shared/email-finder/find` through the API relay with the
profile's address, the name and the domain. `chain.find_emails` runs our own
finder first and the free keys only when ours can't verify. Each address
carries a status: **Verified** or **Likely**. A raw guess is never shown.

**Our own finder** (`app/shared/email_finder/own.py`) works from a name and a
domain and spends nothing:

1. A domain with no MX record takes no email, so it gets no address.
2. A real address of this very person on the domain's record (published on a
   page the client finder read, or verified earlier by a contact service) is
   **Verified**, with where it came from ("Published on acme.com").
3. Otherwise `names.py` reads the domain's known addresses, each with its
   owner's name, for the pattern the company uses (`first.last`, `first`,
   `flast`, `firstlast`, …; accents, titles and particles handled). When two
   or more agree on one pattern, the address it makes for this person is
   **Likely** ("Pattern of 3").

No mail server is asked: this server's port 25 stays closed (the team's
decision), so a pattern address is never called verified.

What a domain teaches is shared (`email_domains`): its real addresses with
their owners' names. They come from the client finder (named addresses at the
company domain its search saw, each confirmed like a channel) and from the
contact services. So every lookup makes the next one at that company better.

**The free keys** (`chain.py`) ask the user's own contact services in turn,
with the keys saved in **Settings → Email finder**: Apollo (work and personal
emails), then Prospeo, Bytemine and Hunter (work emails). They stop at the
first verified address. Each adapter in `services/` keeps only what its
service marks verified (Apollo `verified`, Prospeo `VERIFIED`, Bytemine
`found` with `smtp_result: valid`, Hunter `valid`), never guessed, catch-all or
unknown answers. A verified address from a service replaces a likely one of
ours. A gmail-style domain makes an address personal, whatever the service
calls it.

Emails are stored once per person for the whole team (`linkedin_contacts`,
keyed by the normalized profile address from `app/shared/linkedin.py`). A
verified address is final. A likely one is looked at again on the next click,
since the domain may have learned more by then. The row is locked during a lookup, so
a teammate clicking the same person waits and reads the result instead of
paying again. A service that found nothing for a person isn't asked about them
again for 90 days. A key that ran out of credits is left alone for a day. A
refused key stays out of the chain until a new one is saved. Keys are sealed
per user in `email_service_keys`, like AI provider keys. Found emails ride
along on each contact's `emails` in the watch reply, so a teammate's card
shows them without clicking. An address in that list isn't repeated as a chip.
Adding a service is one module in `services/` with a `SERVICE`.

## Upgrading a database from the job-source era

Until November 2026 jobs came from an Apify actor or Upwork's GraphQL API and
`freelance_jobs` held one 24-hour snapshot per user. `python -m app.db.schema`
converts such a database in place (`SHARE_FREELANCE_JOBS` in
`app/db/schema.py`, which runs only while the old shape is there): rows are
re-keyed to the `~0...` key, the copies of one posting collapse into the most
recently seen, every user's focus and hidden flag become their marks on it,
and their tracks and proposals are pointed at it. The `apify_connections` and
`upwork_connections` tables - stored tokens nothing uses any more - are dropped.

## Tracking

`freelance_job_tracks` has one row per `(user, job)`, created when the job is
focused, with a native-enum stage in pipeline order: `focused`,
`proposal_drafted`, `submitted`, `viewed`, `interviewing`, `hired`,
`declined`, `withdrawn`, `closed`. Every change goes through
`services/tracking.set_stage`, which appends to `freelance_job_track_events`
and applies the side effects: `submitted_at`, `client_replied_at`,
`closed_at`, and the proposal's own status.

Unfocusing a job whose track never left `focused` and holds nothing deletes
the track; anything further along is history and stays.

The shared tools know about tracks: a meeting can be owned by a track
(`meetings.freelance_track_id`, the third leg of the exactly-one-owner check),
and `POST /tracks/{id}/promote` turns a won bid into a maintained job.

## Filling a profile from its link

The profile form fills itself from the freelancer's Upwork link: pasting a
profile link (`/freelancers/~01…`, `/freelancers/<name>`, `/fl/<name>`) fills
at once, and **Fill from link** runs it again. Nothing is saved until Save,
and the profile's name is only filled when it is blank.

1. The portal asks the extension over the relay (`upwork:profile`, the same
   started/done exchange as Refresh; `lib/extension-bridge.ts`).
2. The extension (`lib/upwork-profile.ts`) opens the link in a background tab
   beside the portal, so the page is read signed in, as the user sees it. It
   opens "more" toggles, reads the page's visible text, then reads every other
   view of the same freelancer the page links to (same path, another query:
   the specialized profiles), up to six pages or 75 s. The tab is closed
   whatever happens. A sign-in redirect, a bot check or a page that is not a
   profile comes back as a reason, and the portal says what to do.
3. `POST /freelancing/profiles/import` hands the pages to the user's fast-tier
   model (`app/freelancing/profile_import.py`), which copies the title,
   overview, rate, skills, portfolio, specialized profiles, employment
   history and education verbatim and puts stats, certifications, languages
   and client feedback in the notes. The reply is clipped to the form's
   limits so it always saves.

A model reads the pages rather than selectors, for the same reason captures
are read on the server: an Upwork redesign changes the markup, not the words.

## Writing a profile

The **Profile writer** panel writes the profile from an instruction and
revises it from the next one. The method is the user's own prompt,
`backend/prompts/profile_architect_v3.md` (Elite Profile Architect v3),
loaded verbatim as a byte-frozen system block. A second frozen block,
`CONTRACT` in `app/freelancing/profile_writer.py`, adapts its chat
turn-taking to the editor: the intake is the instructions plus the form, a
missing required field becomes a question in `questions` instead of a pause,
the brief is not confirmed first, and every reply is the complete profile as
JSON (`DOCUMENT`). The prefix (~15k tokens) carries one 1-hour cache mark.

**Employment history and education are the form's own panels** (the
profile's `work_history` and `education` columns). The writer reads them as
the candidate's record and writes them back: Work History keeps one entry per
role in the form, in order, with its company, role, location, dates and type
as given, and turns each role's description into the method's case study;
Education keeps the form's entries as given. Only an empty Education panel
falls back to the method's Section 5, and the writer then asks for the real
school in `questions`.

Versions count toward the next save:

| Action | Version |
|---|---|
| First instruction | 1.1 |
| Each instruction after it | 1.2, 1.3, ... |
| Save profile | 1 |
| Instructions after that save | 2.1, 2.2, ... then Save is 2 |

- `freelancer_profile_versions` holds both kinds (`minor` 0 is a save). A
  version's `document` is the whole written profile: the form's fields
  (`title`, `summary`, `skills`, `hourly_rate`, `work_history`, `education`)
  and what the form has no field for (three annotated titles, portfolio
  direction, cert roadmap, the intelligence brief, questions, a change note).
- `POST /freelancing/profile-versions` queues a `GenerationKind.PROFILE` run
  with the instruction, the version it revises and the form as it is now
  (`material`, so unsaved edits and a fresh link fill count). It is refused
  while another run for the same profile is going, and answers
  `NO_PROVIDER_KEY` at once rather than a minute into the run. The worker
  streams the heavy tier's turn (reasoning shows in the progress panel) and
  stores the draft; the portal puts it in the form.
- A revision sends the instructions that led to its base (the intake as it
  was given) and the base document with the form's fields as they are now,
  so a hand edit is kept unless the instruction changes it.
- `POST`/`PATCH /freelancing/profiles` take `version_id`, the version the form
  was built from. The save records the next whole version: that version's
  document under the saved fields. An unchanged save records nothing. A
  profile created from the New profile form adopts the drafts written before
  it existed (they had no `profile_id`). Profiles report `version`, their
  latest save.
- Clicking a version chip puts that version in the form; the next instruction
  revises it, so an older draft can be taken in another direction.

## Proposals

`freelancer_profiles` holds the freelancer as presented on Upwork; `proposals`
holds one bid per posting with the cover letter, screening answers, bid,
connects estimate and `engine_version`.

A proposal row has a `kind`: `proposal` (the cover letter for Upwork's form)
or `email` (an email to the client, with a `subject`). It is fixed when the
row is made, and every version of the row is written in that form, so a
posting can carry both. The Proposals page's draft dialog, the job panel's
writer and the extension's watch card all offer the switch;
`GET /proposals?kind=` lists one form. An email is sent from its card, the job
panel or its page, from one of the user's email accounts, whose name signs it
(`mailbox_id`; `docs/email.md`).

In the extension the writer lives on the **client watch card** on Upwork
(`upwork-watch.content/Writer.tsx`), as the row under the related portfolio,
beside the client it is written for; the side panel no longer has one. One of
the two rows is open at a time, and the card widens while the writer is. A
content script can't call PhoeniX itself (it runs as Upwork's page: CORS, and
mixed content against an http server), so the writer's calls go through the
background, one port per call (`lib/api-relay.ts`). The port pings while a
call is out, so the worker isn't evicted during a slow one such as
regenerating a screening answer. The relay passes only the proposals,
profiles and generations endpoints. The run itself is a generation on the
server's worker, so closing the card stops following it, not the run.

**Write as** defaults to **No profile** everywhere. `profile_id: null` on
`POST /proposals/generate` means exactly that: the worker writes from the
posting and the instruction alone (the spike becomes a plan, and any ask for
a real project goes in the side notes, never the letter), and never falls back
to the default profile. With
no profile, the account's display name is still given, so an email can sign
off with it.

### Writing a proposal

The **Proposal writer** panel on a proposal's page writes the letter and the
screening answers from the posting and the profile, and revises them from the
next instruction. The method is `backend/prompts/proposal_generator_v2.md`
(the Proposal Agent Instruction, v2), loaded as a byte-frozen system block;
`CONTRACT` in `app/freelancing/proposals/engine.py` adds the editor's
mechanics. On 2026-11-25 the user said their v1 prompt (still in
`proposal_generator_v1.md`, unused) was "lacking". Openings came out as
verdicts ("This isn't X, it's Y"), which they never asked for, and they
shared the two-step ChatGPT flow they used before: a draft, then a follow-up
brief, giving letters they liked. v2 merges v1, that brief and the shape of
their example letter:
- greeting, then the hook as an impression ("What caught my attention…",
  never "This is…" or a "not X but Y" contrast)
- the spike
- the client's key point in depth
- one thing to be careful about
- the general stack in one clause ("…but my strongest fit here is
  specifically **A + B + C**")
- terms only when asked
- a closing question, and "Best," plus the name

It also covers bold on every phrase a skimming client should catch,
portfolios written as `💯 **Name** (site)`, and no em dashes. v2 states the
truth rule itself, so the method and the contract no longer contradict each
other. Edit the craft in the prompt file and the mechanics in `CONTRACT`.

- **No dashes.** The method and the contract forbid em dashes and spaced en
  dashes. `engine._undash` turns any left in the letter, the answers or an
  email into the comma it stood for, so the user never pastes one.
- **Long links.** The writer puts only the bare site beside a portfolio.
  `engine._with_links` appends the full link of any portfolio named by its
  site whose link has a path, one `Name: link` line each, after the closing
  line and before the sign-off (in an answer, at its end). A link already in
  the text is skipped, so revisions never repeat it. Candidates are the
  picks, the instruction's links and the profile's portfolio URLs
  (`engine.portfolio_links`).
- **Output ceiling.** The call's `max_output_tokens` is 32,000. On Sonnet 4.6
  at high effort, thinking alone ran past 10K tokens, and the old 16K cap
  could end the turn before the JSON.

Proposals and emails are written on a model of their own, `engine.MODEL`:
Claude Sonnet 4.6 (`claude-sonnet-4-6`) when the user's provider is Anthropic,
GPT-4.1 (`gpt-4.1`) when it is OpenAI. It is passed to `get_provider` as
`pinned`, so it holds whatever heavy model Settings names; every other task
still runs on the Settings tiers, except web search, which runs on the
low-cost search model.

`CONTRACT` adapts the method to the editor:

- The method's four detective answers come back in `read` (fear, anchor,
  outcome, mirror) and show on the page as **The read**. The letter never
  states them.
- **The experience spike is true.** v1 asked for a fictional project brief.
  v2 and the contract build the spike from the freelancer's real work
  instead: their portfolio, overview, notes, the profile's employment
  history and education, or a project the instruction names or links.
  A real project gets the method's full project-URL depth (domain, the
  constraint behind the core decisions, outcome, a brand-style name).
  With no profile, or when nothing fits, the spike is the plan for the
  client's build, written with the same weight (the decisions the constraint
  forces, the trap a domain expert sidesteps), never as shipped work. When
  the profile states a background (years, kind of products, platforms), one
  clause of it stands behind the plan. Tools the posting doesn't use stay out
  of the letter, even when the profile lists them.
  `spike.basis` (`profile`, `instructions`, `plan`) says which, and the page
  badges it. The letter goes to a real client who hires on it.
- **The letter is finished.** It never says what the freelancer has not done,
  never apologises for a missing project, and never holds a bracketed
  placeholder: a missing fact is left out. Asks for a real project or figure
  go in `questions`, shown beside the letter.
- **Length.** The cover letter's one limit is under 4,000 characters; the
  method's "under 150 words" does not apply (the user lifted it,
  2026-11-24). The contract tells the model, and `engine._fit` keeps it: a
  letter that runs over is cut after its last whole sentence. The email keeps
  its own length.
- **The price.** The worker computes the bid before writing (the freelancer's
  own bid if set, else `engine.bid`) and passes it in `<bid>`. The letter
  names no rate unless the posting asks for a quote, and then states that
  figure.
- A link in the instruction is the method's "project URL". The worker reads
  it first (`proposals/research.py`: http(s) only, at most 3 links, every
  redirect hop checked to resolve to a public address so a link cannot reach
  the metadata service or the VPC) and passes the page text in
  `<researched_pages>`. A page also carries `built_with` when the scripts and
  stylesheets it loads show its stack (Three.js, Webflow, Shopify…; never its
  prose, which may only mention a tool). The version lists every page read in
  `researched`, so the portal's read card shows them.
- **Reference products.** Related-portfolio links the freelancer picked
  (`references` on `/proposals/generate`) are read in the same pass as the
  instruction's links and arrive in `<reference_products>`, one `<product>`
  each with its page (first 4,000 characters) and stack. They stay apart from
  `<researched_pages>`, which may hold the freelancer's own work.
  - They are the bar the build is held to (2026-11-25). Every pick is named
    once as `💯 **Name** (site)`, the site precomputed on each `<product>`.
    The closest one goes where the spike aims at it, and the others where they
    set the feel or the quality bar. They also back the screening answers
    where they sharpen one. A pick is never a weaker tool the build beats, and
    never what the client is not building. Never a sentence that only
    describes another product. Everything said of one comes from its page.
  - Before that (2026-11-24), only the closest pick was linked, and a pick
    that added nothing stayed out. On 2026-11-25 the user said the picks were
    "not working" in the letter or the answers. The letters had cast them as
    tools that "fall short".
  - The picks belong to the proposal. `references` left out of
    `/proposals/generate` (the portal's editor) means "keep the picks of the
    version being revised", read from that version's generation input; `[]`
    drops them. Before this, every portal revision ran with no picks and was
    told to cite only the ones listed.
  - This replaced "every pick appears, named, with its full link" (2026-11-24,
    second pass). That quota produced a paragraph describing other studios'
    games plus three Steam URLs in a 150-word letter, which the user still
    found poor.
  - They are other companies' products, so the letter never says the
    freelancer built them, and they never count as the freelancer's project.
    With a real project, that stays the spike and the product is the bar it
    aims at. A plan spike names its product in `spike.source`.
  - This replaced a rule that cited picks by name and link only. That
    produced "here are some browser-based references: …" at the end of the
    letter, which the user called very poor (2026-11-24).
  - On a revision, the letter cites only the picked set. A
    revision with picks and no instruction gets "Build on the picked
    reference products." The version keeps them in `references`. The email
    contract builds its approach paragraph on them the same way.
- Screening questions are answered in the same voice; a rate or price
  question is answered from `<bid>`, and a fact only the freelancer holds (a
  link, a date) becomes a bracketed placeholder (`[link to the repo]`), never
  an invention. Placeholders appear in these answers only. Answers are matched back to the posting's questions by their
  words, else by position.
- `**bold**` from the model becomes Unicode bold (`upwork_text.from_markdown`),
  which Upwork's plain-text box shows as bold. A markdown link `[name](url)`
  is written out as `name (url)`, since the box shows only the address.
- The bid is not the model's: `engine.bid` keeps the profile's rate inside
  the posting's range (or takes the fixed budget) and `engine.connects` reads
  the posting's price. Both only fill fields that are empty, so a bid the
  freelancer set survives every revision. An email bids nothing and costs no
  connects; its page hides those fields.

### Writing an email

An email has its own method, `backend/prompts/email_writer_v1.md` (the Email
Agent Instruction), and its own contract, `EMAIL_CONTRACT` in `engine.py`. It
does not run the proposal prompt. Edit the craft in the prompt file; change
how it runs here through the contract. The client never gave their address,
so the email first has to read as a courteous note, not a cold pitch. The
shape is:

1. **Greeting**: the person's first name ("Hi Irene,"), else "Hi <company>
   team,", else "Hello,".
2. **Opening and hook**: one honest courtesy for the direct contact ("I hope
   you don't mind me reaching out directly."), then the client's build in
   their own words and the one detail that is most interesting about it. No
   claimed referral or past conversation, and no word on how the address was
   found.
3. **Intro**: title, years and speciality, then the most recent company (the
   role ending "Present", else the latest end date), one real thing built
   there, and the two to four skills from it that matter most for this build.
4. **Approach**: two to four sentences on how the freelancer would build
   theirs: the pieces to connect, the constraint that shapes it, what it
   gives them.
5. **Close**: interest in the next concrete piece, and one low-effort ask.
6. **Sign-off**: "Best regards," and the freelancer's full name.

The body is 180–260 words (never over 300) with three to five short **bold**
phrases on the hook detail, the proof, the approach's priority and the ask.
The model writes `**bold**`, which `from_markdown` stores as Unicode bold.
Copying an email (portal and extension) also puts an HTML twin on the
clipboard, with those letters plain again inside `<b>`, so Gmail or Outlook
pastes real bold. A plain-text box still gets the Unicode look. The subject
is under nine words and carries no markup.
The instruction says who it is to ("To Irene, irene@acme.com"); an address
whose local part is plainly a first name gives that name, a role address
(hello@, info@) gives none. The title and skills are always the best match
for the posting: from the profile when one is picked, else the title and
the two to four skills the posting centres on. Past facts (company, years,
what was built, figures) only ever come from the profile or the
instruction. With no latest company to name, the intro leaves them out and
the approach paragraph carries the proof, so a no-profile email is ready to
send with no placeholders. `lead` (role,
company, skills, `basis`: `profile`, `instructions`, `posting`) shows on the
page as **Intro leads with**; `posting` is badged "Matched to the posting".
An email answers no screening questions, bids nothing and costs no connects.

### Versions

Both kinds number their versions like the profile writer:

| Action | Version |
|---|---|
| First draft | 1.1 |
| Each instruction after it | 1.2, 1.3, ... |
| Save | 1 |
| Instructions after that save | 2.1, 2.2, ... then Save is 2 |

- `proposal_versions` holds both kinds (`minor` 0 is a save). `document` is
  the writing (`subject` for an email, the letter, the answers) plus the
  writer's notes: `read`, `spike` (a letter) or `lead` (an email),
  `questions`, `change_note`, `researched`.
- `proposals.version_id` is the version the row's letter and answers came
  from. A landed draft writes the row and points at itself; a save points at
  the version it recorded. A new instruction revises it.
- `POST /proposals/generate` queues a `GenerationKind.PROPOSAL` run with the
  instruction, the version it revises (`based_on_id`) and the editor's text
  now (`current`, so hand edits are revised rather than lost). With no
  `proposal_id` it creates the proposal and focuses the posting. It answers
  `NO_PROVIDER_KEY` at once, and is refused while another run for the same
  proposal is going. The worker streams the heavy tier's turn.
- `PATCH /proposals/{id}` takes `version_id`, the version the editor was
  built from. When the letter or answers are in the patch, the save records
  the next whole version; an unchanged save records nothing.
- `GET /proposals/{id}/versions` lists them with `running_generation_id`, so
  a page opened mid-run follows it. `DELETE /proposals/{id}/versions/{vid}`
  removes one; if the row held it, the row goes back to the newest version
  left. Numbers are never reused.
- `DELETE /proposals/{id}` removes the proposal and its versions. When it was
  the posting's only proposal, the job leaves the pipeline with it
  (`tracking.untrack`: the track and the focus go, the shared posting stays);
  otherwise the track points at the newest proposal left.

## Client watch and team alerts

While a posting is open on Upwork (its own page, or the slide-over a search
opens), the extension watches its client and tells the team the moment the
client comes back to the posting or starts interviewing.

- **Reading.** `packages/upwork-page/src/store.ts` reads Upwork's own
  job-details store in the page (the one MAIN-world script in the extension) and
  sends `{job, buyer, sands}` as a `store` capture. The backend reads it in
  `capture.read_state`: exact proposal and interview counts, and
  `lastBuyerActivity`, the moment the client was last on the posting. It goes
  through `jobs.register`, so the shared list updates as the client acts.
- **Cadence.** The open page is read once (no request to Upwork). After that,
  every ~2 minutes, a watch with alerts on reloads the posting in a hidden
  frame of the same tab; a watch with alerts off only sends a heartbeat.
- **Whose alert.** Each user's watch (`freelance_job_watches`) keeps its own
  baseline, so their extension announces only what *their* watch saw. Of the
  live watches with alerts on, the earliest started is the **relay**. Only the
  relay's findings become team alerts (`freelance_job_alerts`), and whoever was
  already told by their own watch is marked `local` on it. When the relay
  leaves or misses three heartbeats (6 minutes), the next earliest takes over.
- **Default.** Opening a posting someone is already relaying starts that watch
  with alerts off; the relay tells them anyway. The switch on the on-page card
  (`PATCH /watches/{job_id}`) turns their own checking on.
- **What counts.** A client visit is announced once when first seen within 5
  minutes of happening; activity less than 5 minutes after the last seen visit
  is the same visit. Every rise in the interview count is announced. The team
  feed keeps one alert per visit and per count, across relay handovers.
- **Delivery.** The extension polls `GET /alerts` every 30 seconds and shows an
  OS notification for each new alert that is not `local`. The portal's
  Freelancing bell lists recent alerts and toasts new ones. Postings a user hid
  never alert them.
- **Ending.** A watch ends when no tab in that browser still has the posting
  open: the background sees in-app navigation and tab closes, so a reload keeps
  the watch, its alerts and its place as relay.

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/freelancing/watches` | Heartbeat, with a fresh `state` when there is one; answers alerts on/off, relay, watchers, this watch's events |
| `PATCH /api/v1/freelancing/watches/{job_id}` | `{notify}`: this user's alerts for the posting |
| `DELETE /api/v1/freelancing/watches/{job_id}` | The posting is no longer open in this browser |
| `GET /api/v1/freelancing/alerts?after=&limit=` | The team feed, newest first, with a `cursor` for the next poll |

## In the desktop app

The desktop app has its own Upwork browser: Upwork pages open as tabs beside
the job list on Freelancing → Jobs (see `docs/desktop.md`). Its pages run the extension's readers from
`packages/upwork-page`, so a posting gets in the same way, and its side bar
offers the watch card's tools on the same endpoints: client watch, client
finder, related portfolio, and the proposal and email writer. A per-job tool
added to the watch card belongs in `components/upwork-browser/` too.
