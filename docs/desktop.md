# The desktop app

`apps/desktop` is a [Tauri](https://tauri.app) window around the portal. There is
one frontend: `apps/web` is served by Next as the website, and exported as plain
files for the app. The backend is the same server for both.

## Building

Install Rust (<https://rustup.rs>) and, on Linux, the libraries in
`.github/workflows/desktop.yml`. Then, from the repository root:

```bash
npm run dev:desktop      # needs port 3000; stop `npm run dev:web` first
npm run build:desktop    # installers land in apps/desktop/src-tauri/target/release/bundle
npm run icons -w @phoenix/desktop   # after the logo changes
```

A build needs the signing key below. To try one without it:
`npm run build -w @phoenix/desktop -- --no-sign`.

Windows and macOS warn when an installer is first opened, as it carries no
certificate of theirs. Updates are not affected.

## Releasing a version

The pages are inside the app, so a frontend change reaches installed copies as a
new version. Commit, then push a tag with a higher number:

```bash
git tag v0.3.0 && git push origin v0.3.0
```

The **Desktop app** workflow builds Windows, macOS and Linux and sends each to
the server. Installed apps look there when they open and every hour after,
download the new version quietly, and offer **Restart to update**. They never
restart by themselves. Settings → Appearance shows the version and has the same
button. Started by hand from the Actions tab, the workflow only builds. (GitHub
shows that button once the workflow is on the default branch; tags work from any.)

To release from one computer instead, raise the version in
`apps/desktop/package.json`, then `npm run build:desktop` and
`npm run publish:desktop`. That covers only the system it runs on.

Deploy the backend first when a release needs a backend change, and keep the old
requests working until people have updated.

### Once per repository

In GitHub, Settings → Secrets and variables → Actions:

| | |
| --- | --- |
| Variable `PHOENIX_SERVER` | The server's address, such as `http://host:8000`. GitHub has to be able to reach it |
| Secret `TAURI_SIGNING_PRIVATE_KEY` | The contents of the private key file |

On your own computer, set `TAURI_SIGNING_PRIVATE_KEY` to the file's path, and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to nothing.

### The signing key

Installed apps accept only what this key signed, and so does the server: that is
why publishing asks for no login. Keep a copy in a password manager, and not on
the server, which is the one thing the signature protects against. **If it is
lost, installed apps can no longer be updated** and everyone has to install
again by hand. Its public half is `plugins.updater.pubkey` in `tauri.conf.json`.

The server may be plain `http`, so that is allowed there
(`dangerousInsecureTransportProtocol`). The signature covers the file and its
version, so nobody on the way can change either. Remove that line once the
server has `https`.

| | |
| --- | --- |
| `src-tauri/src/updates.rs` | Fetches, checks and installs |
| `apps/web/src/components/desktop/updates.tsx` | The notice and the Settings row |
| `backend/app/api/v1/desktop.py` | What the app asks, and where a build is sent |
| `backend/var/desktop/` | The newest build of each kind; not in git |

## What differs from a browser tab

| | Website | Desktop app |
| --- | --- | --- |
| Server address | Built in (`NEXT_PUBLIC_API_URL`) | Starts from that; changed in Settings, or on the screen shown when nothing answers at launch |
| Downloads | The browser's | Saved to Downloads, with "Show file" |
| Links out | New tab | The default browser |
| The extension | Window messages, `portal-bridge.content.ts` | The extension connects to `ws://127.0.0.1:47615`, `lib/desktop-link.ts` and `src-tauri/src/bridge.rs` |

`lib/desktop.ts` (`isDesktop`) is the only place that tells them apart.

The app listens on this computer only, and accepts only browser extensions: a
web page cannot fake the `chrome-extension://` origin its browser sends. The
extension tries to connect every 30 seconds, so allow it that long after opening
the app. With several browsers connected, requests go to the latest.

## Rules for pages

The app ships files, with no Next server behind them:

- No `[id]` routes, route handlers, or `next/headers`. A record's page takes
  `?id=` and is wrapped in `RecordPage`; link to it through `lib/routes.ts`.
- Anything needing a server belongs in the backend.
- `next build` run by Tauri fails on a page that breaks this.
