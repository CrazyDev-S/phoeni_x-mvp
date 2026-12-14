# Auto apply

**Remote > Auto apply** applies to the remote jobs posted in the last seven days
on the job sites a user switches on, in a browser on the server they can watch.

1. **Find** (`boards.py`, `sources.py`, `queue.py`): `job_boards` is a shared
   directory of companies on Greenhouse (the jobs MyGreenhouse lists), Lever and
   Ashby, loaded from `boards.txt`. Each board's public feed is read about daily,
   one request a second per site, only while someone has that site on; a company a
   user named is read hourly. A user's queue is whatever was found that matches
   their title words and places, and follows every change to them. A whole site
   needs title words.
2. **Any other site** (Talent Hop, a company's own page): the extension's **Send to
   Auto apply** queues the job in a tab, from the Greenhouse, Lever or Ashby links
   on the page. The server does not visit the site.
3. **Tailor** (`tailor.py`): one small model call returns edits to the summary,
   skill order and a few bullets. Employers, titles, dates and education are not
   in its hands, and an edit with a figure the resume lacks is dropped.
4. **Fill** (`hands.py`): the extension's own scan and fill code, bundled into
   `page-engine.js`. Run `npm run page-engine` after changing `scan.ts`,
   `fill.ts` or `page-engine.ts`.
5. **Look** (`look.py`): where text is not enough (an unlabelled field, a form
   that refuses), the model is shown screenshots.
6. **Submit** (`apply.py`): recorded as an application once the site confirms.

Until its form is open, a job shows its posting (`posting-view.tsx`): the site's own
page in the desktop app, a picture of it on the website. From then on the panel
shows the server's browser as it works, in both.

`runner.py` is the loop, one job at a time per user, inside the API process
because the portal watches its browser over a WebSocket.

`python -m app.remote.autoapply.directory CC-MAIN-2026-47` (with the newest crawl
id from index.commoncrawl.org) adds new companies to `boards.txt`.

## What it will not do

- **Crawl sites that forbid it.** Jobot's terms ban automated tools, and Jobot and
  Talent Hop both keep bots off their job pages in robots.txt. Neither is read.
- **Get past bot detection.** The browser does not disguise itself, and a human
  check is the user's: the job keeps its page open for 30 minutes as "Your turn",
  the next one starts, and it carries on by itself once the check is passed.
- **Send a made-up career.** Only resumes the user uploaded are offered
  (`services.usable_resumes`); a generated one can hold invented employers.
- **Guess.** A required question with no known answer goes to the user. The answer
  joins their autofill answers, so it is asked once.
- **Apply twice.** `submitted_at` is set before Submit is pressed. A run cut off
  after that is never repeated without the user.
- **Reach the server's own network.** Every request a page makes is checked
  against private addresses (`core/net.py`).
