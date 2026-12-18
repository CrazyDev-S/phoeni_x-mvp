# Email

**Email** is a tool in both portals (`/freelancing/email`, `/remote/email`). It holds
the user's mailboxes and the one outbox that every feature sends through. From it
the user emails the clients the Upwork client finder found addresses for. Outreach
lists send through the same outbox.

The server never connects to a mailbox. It holds no password, no SMTP and no
provider sign-in. The PhoeniX extension writes and sends each email in the user's
own Gmail or Outlook tab, the way they would by hand.

## The three tabs

- **Upwork clients**: a compose laid out like a webmail one, From, To, Subject and
  the email, beside every live posting whose client has an address (newest find
  first).
  - **From**: the user picks the mailbox. It is filled in only when there is just
    one, and the pick stays while they move from client to client.
  - **To**: the user types any address (Enter, a comma or a space makes it a chip;
    one still being typed goes too, once it is a whole address). Below it,
    **Found on Upwork** lists what the finders found: from the email finder (Verified
    or Likely) or from a page the client finder read (Published, or Unconfirmed when
    nothing showed it), each with this user's last email to it. Ticking puts it on
    the To line. Verified and Published addresses not yet emailed start there; Likely
    and Unconfirmed ones are left to the user.
  - The subject and body start from the user's newest email draft for that posting
    (the writer's `kind=email` proposal). Each address gets its own email; one that
    already has an email waiting is left out.
  - `?job=` opens any live posting, also one with no address found yet
    (`GET /upwork/{job_id}`): the user types the address.
- **Outbox**: every email, waiting, sent or failed, newest first, with where it came
  from (the posting, or the Outreach list). A failed one can go again (from the first
  working mailbox if its own was removed). A waiting one can be taken out.
- **Mailboxes**: which webmail (Gmail / Google Workspace, Outlook.com, Outlook for
  work or school), the address, and the most emails in 24 hours. Each row shows
  whether its webmail tab is open in this browser. Test sends the mailbox a test
  email with a file attached. Try again lifts a hold.

Ways in: the sidebar; **Send to client** on an email draft (it saves the draft
first); the mail icon on the client finder's card on Upwork (`?job=`); and
**Mailboxes** on Outreach.

## The outbox (`shared/mail/outbox.py`)

- `outbox_emails` holds one row per email: `source` is `upwork` (with `job_id`) or
  `outreach` (with `outreach_contact_id`, one row per contact, reused when it goes
  again). `about` keeps the posting's title or the list's name as the record.
- A mailbox sends its next email once 45 seconds have passed since its last, within
  its 24-hour limit.
- `POST /outbox/next` hands the extension the next due email, already marked
  `sending` and committed, so it can never go twice. The extension sends the
  webmail tabs it has open (`tabs`), and only those mailboxes are claimed. The others
  wait for their tab, which needs no hold.
- One the browser never reports on fails after 5 minutes with "check your Sent
  folder" (`run_outbox`). A late "sent" report still counts.
- Outcomes: `sent`; `mailbox` (signed out, the page changed: the mailbox is held and
  the email waits); `waiting` (its tab closed: back in the queue, not held);
  `temporary` (retried in 10 minutes, three times at most); `failed`.
- Outreach contacts keep only their preparing state. Once a contact's email is in
  the outbox, its outbox status is what the list shows, so there is one source of
  truth. `/outbox/{id}/attachment` serves Outreach's fitted resume.

## How the extension sends (`extension/src/lib/mail.ts`, `webmail.ts`)

- It never opens a tab. It looks for the mailbox's tab already open in the
  browser: Gmail's tab title names its account, so a Gmail tab signed in to another
  account is never used. Outlook's page doesn't say, so any Outlook tab serves. A tab
  the browser put to sleep to save memory is reloaded in place.
- In the tab, `sendInPage` does what a person does, with a person's pause between
  steps. It presses Compose (Gmail's `[gh=cm]`, or Gmail's own `?compose=new`
  route) or New mail. It types the address in To and moves to the subject, which
  makes the address a recipient. Then it types the subject and the words above any
  signature, attaches the file (the message's own file box, else dropped on it, and
  only this message's text counts as attached), and presses Send (else Ctrl+Enter).
  It confirms the message closed.
- Each field is typed in one go (`execCommand insertText`, which the page sees as
  typing), so nothing the person does in that tab can land between the letters.
- Waits go through the background (`mail:sleep`), not the page's timers. Chrome
  lets a timer in a tab out of sight fire only once a minute, and the webmail tab
  usually is out of sight.
- It wakes on a 5-minute alarm, when the next email is due, when a webmail tab
  finishes loading, and when the portal asks (`mail:send`). The portal also asks
  `mail:hello` (is it here, which webmail tabs are open) and `mail:test`.
- Every step checks what it did and says which one failed. A failure not about the
  recipient holds the mailbox, and the email waits for the user to fix it.

## What it will not do

- Connect to a mailbox from the server, or use a provider API.
- Open a tab, or send from a Gmail account other than the mailbox's.
- Send twice, or keep sending through a mailbox that can't.
- Send while the browser with the extension is closed, or while the mailbox's
  webmail isn't open in it: the outbox waits.
