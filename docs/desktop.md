# The desktop app

`apps/desktop` is a [Tauri](https://tauri.app) window around the portal. There is
one frontend: `apps/web` is served by Next as the website, and exported as plain
files for the app. The backend is the same server for both.

## See the frontend as an app

On your own computer, from the repository root:

```bash
npm run dev:desktop
```

The app opens with the pages in `apps/web`, and shows each edit as you save it.
It starts the pages itself, on port 3000, so stop `npm run dev:web` first. The
first run compiles the window, which takes a few minutes; later ones take
seconds. If it cannot find the server, it asks for the address once and
remembers it.

Once per computer:

1. Install Rust: <https://rustup.rs>. On Windows, accept the Visual Studio C++
   tools it offers. On a Mac, run `xcode-select --install`. On Linux, install
   [Tauri's libraries](https://v2.tauri.app/start/prerequisites/#linux).
2. Run `npm install` in the repository.

The app's pages are built with Webpack, the website's with Turbopack. Turbopack
quits on Windows (`EBUSY`, `os error 32`) when another program, such as an
antivirus, has a file open that it has just written.

`failed to run 'cargo metadata'` means Rust is missing, or the terminal was open
before it was installed. The app needs a screen, so it does not run on the server.

## An installer, to give the app to someone

```bash
npm run build:desktop    # lands in apps/desktop/src-tauri/target/release/bundle
```

It is for the system it is built on. The pages are inside it, so a later
frontend change needs a new installer. Windows and macOS warn when it is first
opened, as it carries no certificate of theirs.

After the logo changes: `npm run icons -w @phoenix/desktop`.

## What differs from a browser tab

| | Website | Desktop app |
| --- | --- | --- |
| Server address | Built in (`NEXT_PUBLIC_API_URL`) | Starts from that; changed in Settings, or on the screen shown when nothing answers at launch |
| Downloads | The browser's | Saved to Downloads, with "Show file" |
| Links out | New tab | Never out of the app: the portal's own pages at their route, Upwork's in the Upwork browser, any other site as a page in place of the portal's (`lib/in-app.ts`, `open_link` in `main.rs`); mail in the mail app |
| A job posting in Auto apply | A picture taken by the server, as most sites refuse to be framed | The site's own page, live, from this computer |
| The extension | Window messages, `portal-bridge.content.ts` | The extension connects to `ws://127.0.0.1:47615`, `lib/desktop-link.ts` and `src-tauri/src/bridge.rs` |

`lib/desktop.ts` (`isDesktop`) is the only place that tells them apart.

The app listens on this computer only, and accepts only browser extensions: a
web page cannot fake the `chrome-extension://` origin its browser sends. The
extension tries to connect every 30 seconds, so allow it that long after opening
the app. On Windows that line is opened on Windows' own TCP (`src-tauri/src/winsock.rs`),
below the layers some VPNs add to every program: Astrill's (`ASProxy64.dll`)
crashed the app on the first connection. With several browsers connected, requests go to the latest.

## Other sites' pages

`WebPage` (`components/desktop/web-page.tsx`, `src-tauri/src/pages.rs`) shows any
site inside the window. It is a second browser laid over a part of the portal's
page, not a frame, so a site cannot refuse it. Three things follow:

- It covers whatever the portal draws there. `placeIn` in `lib/web-page.ts` looks
  once a frame for a dialog, menu or notice in front of it, and shrinks the page
  to the largest part left clear, so the page stays in sight while the user works
  beside it. It never hides for a menu that is open elsewhere: Radix turns off
  the pointer for the whole portal while one is open, and a plain
  `elementFromPoint` then misses the page and reads it as covered. Dialogs that
  sit beside such a page open over the job list instead (Auto apply's "Where to
  apply").
- It is a stranger. Tauri refuses it every command, the app's own included. Keep
  `capabilities/default.json` on `"webviews": ["main"]`. The one capability with a
  `remote` address is `capabilities/upwork.json`, below: it grants `page_report`
  and nothing else, only to the Upwork browser's pages on `https://www.upwork.com`.
  Every command is listed in `build.rs` (`AppManifest::commands`), so each one
  needs its `allow-…` permission; add a new command to both.
- Two browsers in one window need Tauri's `unstable` feature. `get_webview_window`
  then finds nothing while a page is open: use `get_window`.

## The Upwork browser

In the app, Freelancing → **Jobs** is a row of tabs, as an editor shows
files: the job list is the first tab, always there and never closed, and
every Upwork page opened from the portal is a tab after it, with the
extension's per-job tools in a side bar (`components/upwork-browser/workspace.tsx`,
`JobTabs`). Every "Open on Upwork" and "Apply" in the portal opens there as a
new tab and brings the Jobs page forward, keeping a job open in its panel
(`components/upwork-browser/open-upwork.tsx`); on the website it opens a new
browser tab, as before. The list tab stays mounted while a page's tab is
shown, so it comes back scrolled and filtered as it was left; a visit starts
on it. The proxy bar and the tabs stay at the top while the list scrolls.

- **One sign-in.** Its pages share a browser profile of their own
  (`page_open` with `profile: "upwork"`, kept in the app's data folder under
  `browsers/upwork`), signed in once and kept between runs, apart from every
  other page the app shows. A Google sign-in popup may not work there: sign in
  with Upwork's own email and password.
- **Tabs.** `lib/upwork-browser/browser.ts` keeps the tabs (saved in this
  computer's storage), one live page per opened tab, hidden while another is
  shown or the person is elsewhere in the portal, so pages and watches go on
  in the background. Links that ask for a new tab open a tab (`tabs: true`,
  `page-new-tab`); links off Upwork open in the app's page view
  (`lib/in-app.ts`), as every link out does. Ctrl+W, T,
  Tab and Shift+Tab work in the portal and inside the page; Ctrl+L, from the
  portal, goes to the address.
- **A proxy, if wanted.** Optional: the tabs go Direct until a proxy is chosen
  in the proxy bar above them (the same list and choice as Auto apply's,
  `lib/proxy.ts`), and then all go through it. From one proxy to another the
  relay moves them at once; between Direct and a proxy each tab's page opens
  again where it was, as a webview's way out is fixed when it opens. Proxied
  pages sign in apart (`browsers/upwork-proxied`), so a session made through
  the proxy never goes out from this computer's own address.
- **The page's agent.** Every page runs `lib/upwork-browser/agent.ts` before
  Upwork's own scripts. On `www.upwork.com` only, it reads the page with the
  extension's own readers (`packages/upwork-page`, shared with the extension)
  and reports through `page_report`: the postings it shows (captured into the
  shared list as the extension does, and a list refreshed every 5 minutes),
  shortcuts, and answers to the portal's questions (`page_eval`), such as
  Upwork's job store for the client watch and the page text for the client
  finder.
- **The side bar** (`components/upwork-browser/side-bar.tsx`) shows, on a job's
  page or its proposal form: the client watch (the same `/watches` heartbeat
  and alerts as the extension, toasts in the portal), the client finder,
  related portfolio and the proposal and email writer, one open at a time. On
  a list it shows what the list put in the shared list.

## A proxy for those pages

Auto apply and the Jobs tabs have a Proxy bar at the top, in the app only:
Direct, or one of the user's servers, one click apart, with the address sites
see through it. The list is a server a line, as providers list them or as the
SmartProxy extension writes them, so either pastes in:

```
host:port:username:password
[SmartProxy Servers]
host:port [HTTP|HTTPS|SOCKS4|SOCKS5] [Name] [Username] [Password]
```

The first is HTTP, its password running to the line's end. All after
`host:port` may be left off (HTTP, named `host:port`); servers left unnamed on
one host:port, as a provider's gateway with a login a session, are numbered
(`host:port #2`). Edit list writes each back in the shorter form that reads the
same. It is kept in this computer's storage (`lib/proxy.ts`), never sent to the
server.

A webview takes only an `http://` or `socks5://` proxy, without a sign-in, and
fixes it when its browser starts. So a proxied page goes to a relay on 127.0.0.1
(`src-tauri/src/proxy.rs`), which goes through the chosen proxy with any of the
four protocols, signed in. Changing proxy cuts the relay's open lines, and the
page reloads through the new one without opening again; Direct and back opens it
again, as its own browser (`browsers/proxied`). On Windows the relay's sockets are
made like the extension's line, below VPN layers. Not on macOS: its webview needs
macOS 14 and a build feature for a proxy, and would ignore it silently otherwise.

## Rules for pages

The app ships files, with no Next server behind them:

- No `[id]` routes, route handlers, or `next/headers`. A record's page takes
  `?id=` and is wrapped in `RecordPage`; link to it through `lib/routes.ts`.
- Anything needing a server belongs in the backend.
- `next build` run by Tauri fails on a page that breaks this.
