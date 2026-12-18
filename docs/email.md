# Email

**Email** is a tool in both portals (`/freelancing/email`, `/remote/email`): the
user's email accounts, each registered, connected, tested and checked. Emails are
sent where they are written, and what became of each one shows there too: an
Upwork email on its proposal (on the posting's card on Upwork and on its page in
the portal), an Outreach email on its list.

The server never connects to a mailbox. It holds no password, no SMTP and no
provider sign-in. The PhoeniX extension writes and sends each email in the user's
own Gmail or Outlook tab, the way they would by hand.

## Email accounts

Accounts are found, not typed in. Each browser's extension reads every Gmail and
Outlook tab open in it (`readInPage`: the address, the person's name, whether it
can write; it clicks nothing) and posts `{browser, accounts}` to `/email/sync`.
One `mail_browsers` row per browser keeps its last word
(`shared/mail/presence.py`).

- **Open in your browsers** lists the accounts open and not registered
  (`/available`), each with **Register** (the sender's name filled from the
  account). An Outlook tab that doesn't show its address asks for it.
- **Registered** accounts show how they stand in whichever browser has them
  (`presence.standing`): Ready, Resting, Signed out, Can't read the page, Not
  open, or Offline (no browser has reported lately). **Held** is a send that
  failed in a way that needs the user; its emails wait, and **Try again** lifts it.
- **Test** has the browser that has the account ready send it a test email, with
  a file attached, from its own tab, within seconds. It is refused at once, with
  why, when no browser online has it ready.
- **Scheduled check** (1, 10 or 30 minutes, or none; 10 by default) is how often
  each browser reports on its own. It also reports when it starts, when a webmail
  tab loads, and when the server asks. A browser that misses two checks counts
  for nothing.
- **Check now** has every browser online report at once (`POST /check`), and
  comes back once they have.

## The live line (`shared/mail/live.py`, `extension/src/lib/mail-line.ts`)

Every browser with the extension signed in holds one WebSocket to the server
(`/email/live`, the first message is `{token, browser}`). Anything that puts work
in a browser's way wakes the user's browsers the moment it is committed
(`live.wake`, run after the commit, never before): a test asked for, emails
queued (Upwork `/send`, Outreach, a retry), a held mailbox let go, a new
schedule, **Check now**. Each browser then syncs, and the one that has the
mailbox ready takes the test or claims the email. That's whichever browser or
device the portal was used in, the desktop app included. A wake reaches the
browser in milliseconds.

The extension says `awake` every 20 seconds, which keeps its worker running, as
Chrome intends for a WebSocket. A dropped line opens again 3 seconds later, or at
the worker's next alarm (every 30 seconds), and syncs once open, in case a word
was missed. A token the server refuses (4401) waits for new settings. One
process holds the lines, as it holds the auto apply live views.

A test no browser takes within 30 seconds ends with why (`presence.settle`).

## Sending an Upwork email

An email proposal (the writer's `kind=email`) is sent from two places, alike:

- **The posting's card on Upwork**: the writer's Email mode. The subject and the
  body it writes are editable in place; Revise builds on the edits, and they are
  saved as the next version when the email goes. Under them: **From**, **To**,
  **Found on Upwork**, **Send**, and a line for each email sent. The client
  finder's mail icon opens it.
- **The proposal's page in the portal**: the **Send** panel beside the email.

In both:

- **From**: the account it goes from, and whose name signs it. The email keeps its
  own (`proposals.mailbox_id`); a new one takes the one last picked in this
  browser, else the only one. The draft dialog asks for it too.
- **The sign-off follows the sender**: the writer signs with the sender's name
  (`sign_as`, over the profile's). Changing the sender swaps the name in the
  sign-off. A body still signed "[Your name]" gets the sender's name when it goes,
  and says so beforehand.
- **To**: the user types any address (Enter, a comma or a space makes it a chip).
  **Found on Upwork** lists what the finders found: from the email finder
  (Verified or Likely) or from a page the client finder read (Published, or
  Unconfirmed when nothing showed it), each with this user's last email to it.
  Ticking puts it on the To line.
- **Send** saves the email first (what is stored is what goes), then
  `POST /send` queues one email to each address. One already on its way is left
  out.
- Each email's line: waiting for the account's tab, being written in it, sent, or
  failed with why (Retry). A waiting one can be taken out.
- Once one is sent, the proposal is **Sent** and the posting's track moves to
  Submitted. The Proposals list shows each email's sends where a letter shows its
  bid. **Mark sent** is for an email sent outside PhoeniX.

## The outbox (`shared/mail/outbox.py`)

- `outbox_emails` holds one row per email: `source` is `upwork` (with `job_id` and
  `proposal_id`, the email proposal it is) or `outreach` (with
  `outreach_contact_id`, one row per contact, reused when it goes again). `about`
  keeps the posting's title or the list's name as the record.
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
- In the tab, `sendInPage` does what a person does. Each step waits only for what
  the page shows it needs (the message open, the address taken, the file
  uploaded, Send enabled), never for a set time, so an email is written and sent
  in a few seconds. The pace between emails is the outbox's 45 seconds. It
  presses Compose (Gmail's `[gh=cm]`, or Gmail's own `?compose=new`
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
- It sends when the live line says to look, when the next email is due (an
  alarm set from the outbox's `wait_seconds`), and when a webmail tab finishes
  loading.
- Every step checks what it did and says which one failed. A failure not about the
  recipient holds the mailbox, and the email waits for the user to fix it.

## What it will not do

- Connect to a mailbox from the server, or use a provider API.
- Open a tab, or send from a Gmail account other than the mailbox's.
- Send twice, or keep sending through a mailbox that can't.
- Send while the browser with the extension is closed, or while the mailbox's
  webmail isn't open in it: the outbox waits.
