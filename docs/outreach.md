# Outreach

**Remote > Outreach** writes to companies directly. The user uploads an email
list, and each address gets its company researched, the user's resume fitted
to that company, and an email written for them to read, edit and send from
their own mailbox.

1. **Mailboxes** are Email's accounts (`docs/email.md`): the user's own webmail,
   which the PhoeniX extension sends from in the user's own tab. A list picks one.
2. **The list** (`sheet.py`): `.xlsx` or `.csv`, any layout. Addresses are found
   in every cell, several to a cell. A header row, when there is one, names the
   other columns (name, company, website, title) by their words. Duplicates and
   invalid addresses are dropped, 1,000 at most. Gmail-style domains say nothing
   about the employer; `info@`/`careers@` are shared inboxes, greeted as the team.
   An address already emailed, from an earlier list or an Upwork posting, starts skipped.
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
7. **Send**: from one of the user's email accounts (`docs/email.md`) into the
   one outbox, then one email per
   mailbox every 45 seconds, within its 24-hour limit, with the fitted resume
   attached as a PDF in the portal's chosen look. Once a contact's email is in
   the outbox, its outbox status (queued, sending, sent, failed) is the
   contact's. Hold takes it out; editing the email while it waits edits what goes.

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

## How it is sent

Email sends it (`docs/email.md`): the extension writes and sends each email in
the user's own Gmail or Outlook tab, never a new one, and attaches the fitted
resume from `/api/v1/shared/email/outbox/{id}/attachment`.

## What it will not do

- **Send twice, or through a mailbox that can't**: see Email (`docs/email.md`).
- **Invent.** The email draws only on the research and the resume: no referral,
  mutual contact or past conversation, and no skill the resume lacks.
- **Connect to a mailbox from the server**, or use a provider API. The
  webmail's own page sends, as the person would.
