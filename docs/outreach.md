# Outreach

**Remote > Outreach** writes to companies directly. The user uploads an email
list, and each address gets its company researched, the user's resume fitted
to that company, and an email written for them to read, edit and send from
their own mailbox.

1. **Mailboxes**: the user's own webmail, Gmail (or Google Workspace),
   Outlook.com, or Outlook for work or school. The server never connects to
   it and holds no password: the PhoeniX extension sends from it in the
   user's browser, where they are already signed in. A mailbox is only which
   webmail, which address, and how many emails a day.
2. **The list** (`sheet.py`): `.xlsx` or `.csv`, any layout. Addresses are found
   in every cell, several to a cell. A header row, when there is one, names the
   other columns (name, company, website, title) by their words. Duplicates and
   invalid addresses are dropped, 1,000 at most. Gmail-style domains say nothing
   about the employer; `info@`/`careers@` are shared inboxes, greeted as the team.
   An address already emailed from an earlier list starts skipped.
3. **Website** (`site.py`): the sheet's column, else the address's domain, opened
   and read as a head start. A personal address with no company or website
   fails at once, saying what to add.
4. **Research** (`research.py`): one call on the low-cost `search` tier with web
   search. It finds the industry, core focus, flagship and other products,
   technologies, open jobs with links, and key projects, and keeps the sources.
   It is stored per company (`outreach_companies`) and reused by every contact
   there for 30 days.
5. **Resume** (`prepare.py`): the list's base resume fitted to the research with
   Auto apply's one-call fit (`autoapply/tailor.fit`): summary, skill order, a few
   bullets, never a new fact. It is saved as a tailored resume (`job_source =
   outreach`), so it opens, edits, exports and upgrades like any other. A
   company keeps one: researching again rewrites it in place.
6. **Email** (`draft.py`, `prompts/outreach_email_v1.md`): salutation; what the
   sender understands of the company's key projects and why they are writing;
   their matching skills and similar work at earlier employers; availability
   for a call even with no opening. It runs on the heavy model. The sign-off
   comes from the resume header.
7. **Send**: into the outbox, then one email per mailbox every 45 seconds,
   within its 24-hour limit, with the fitted resume attached as a PDF in the
   portal's chosen look. The server keeps the pace (`loop.claim`); the
   extension does the sending (below).

Measured on a real company: about 35 seconds and $0.06 a contact, research
included. Full tailoring (`TAILOR_JOB`) averages 7 to 9 minutes and $0.46 to
$0.48 a resume, which is why a list uses the fit. The full upgrade stays one
click away on the resume.

## How it runs

- One `outreach` generation per contact on the shared worker queue. The loop
  (`loop.py`, started in `main.py`) feeds a list **two contacts per user at a
  time**, so a list of hundreds never holds up anyone's resumes or proposals.
  A contact picked by hand starts at once.
- The company row is locked while its research runs, so a second contact there
  waits and reuses it.
- **No flush before the last progress event.** A flush writes the generation
  row, which locks it for the job's transaction, and `emit_now` updates that row
  from its own connection: it would wait forever.
- The loop settles contacts whose run failed or was stopped, so the worker step
  needs no failure handling of its own.

## How the extension sends

- `POST /outreach/outbox/next` hands the extension the next due email, already
  marked `sending`. The extension (`extension/src/lib/outreach.ts`) fetches its
  PDF (`GET /contacts/{id}/attachment`), opens the provider's own compose link
  with the recipient and subject in one pinned background tab, and
  `lib/webmail.ts` types the body above any signature, attaches the file
  (the page's file box, else dropped on the email) and presses Send (the Send
  button, else Ctrl+Enter). It reports `sent`, `mailbox`, `temporary` or
  `failed` to `POST /contacts/{id}/delivery`.
- It wakes on a 5-minute alarm, at the moment the server says the next email
  is due, and when the portal's Send asks it to through the portal bridge
  (`outreach:send`). The portal also asks it `outreach:hello` to show whether
  it is there, and `outreach:test` sends a mailbox a test email with a file.
- Gmail's link carries `authuser`, so it sends from the right account or
  lands on Google's sign-in. Outlook sends from whichever account is signed
  in there.
- Every step checks what it did and says which one failed. Anything not about
  the recipient (signed out, the page changed) holds the mailbox and puts the
  email back in the queue; Send again, or a passing Test, lifts the hold.
- The tab closes once the outbox is empty, 12 seconds after the last send, so
  a provider's "undo send" in the page has gone through.

## What it will not do

- **Send twice.** An email is marked `sending` and committed before the
  extension gets it. One the browser never reports on fails after 5 minutes
  with "check your Sent folder" and is never resent by itself; a late "sent"
  report still counts.
- **Keep sending through a mailbox that can't.** The mailbox is held with its
  problem shown, and its queue waits until the user fixes it. A resume that
  didn't download is retried in 10 minutes, three times at most.
- **Invent.** The email draws only on the research and the resume: no referral,
  mutual contact or past conversation, and no skill the resume lacks.
- **Connect to a mailbox from the server**, or use a provider API. The
  webmail's own page sends, as the person would. Nothing sends while the
  browser with the extension is closed: the outbox waits for it.
