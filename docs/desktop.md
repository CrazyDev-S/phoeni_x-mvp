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
| Links out | New tab | The default browser |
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
  once a frame and hides it while a dialog, menu or notice is in front.
- It is a stranger. Tauri refuses it every command, the app's own included. Never
  add a capability with a `remote` address, and keep the one there is on
  `"webviews": ["main"]`.
- Two browsers in one window need Tauri's `unstable` feature. `get_webview_window`
  then finds nothing while a page is open: use `get_window`.

## Rules for pages

The app ships files, with no Next server behind them:

- No `[id]` routes, route handlers, or `next/headers`. A record's page takes
  `?id=` and is wrapped in `RecordPage`; link to it through `lib/routes.ts`.
- Anything needing a server belongs in the backend.
- `next build` run by Tauri fails on a page that breaks this.
