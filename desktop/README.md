**English** | [繁體中文](README.zh-TW.md)

# Desktop app

The Harness Relay desktop app (Electron) for macOS, Windows and Linux: the same server `npm start` runs, started in the background, with the chat in a window of its own and a tray menu. People install it from the [website](https://harnessrelay.app/) or [Releases](https://github.com/Agentic-System-Lab/harness-relay/releases); how to use it is in the [user guide](../docs/user-guide.md#desktop-app).

This page is for working on it. The details are in the developer guide, [The desktop app](../docs/developer-guide.md#the-desktop-app), and the design in the architecture, [Desktop app](../docs/architecture.md#desktop-app).

## A package of its own

`desktop/` has its own `package.json` and lockfile, so a root `npm install` never downloads Electron (about 100 MB) for people who use `npm start`. It uses the root's `tsx` and `typescript`, so install the root first:

```bash
npm install                      # the root, once
npm install --prefix desktop     # Electron, electron-builder and esbuild, once
```

## Commands

Run them from the repository's root.

| Command | What it does |
| --- | --- |
| `npm run desktop` | Build the UI and the app (`desktop/build/`) and run it without installing it |
| `npm run desktop:dist` | The same, then make the installer for this system in `desktop/release/` (`.dmg`, `.exe`, `.AppImage`; not signed for distribution); `-- --output <folder>` puts it elsewhere |
| `npm run desktop:typecheck` | Typecheck the app (`desktop/tsconfig.json`) |
| `npm --prefix desktop run format` | Format the app's code with Prettier, with the repository's settings (`.prettierrc.json`; `desktop/.prettierignore`: what it leaves alone); `format:check` checks it. The root's `npm run format` formats it too |
| `npx tsx desktop/scripts/smoke.ts` | Run the bundled server the way the app does, with plain Node standing in for Electron, and check what the app needs of it, a question answered by the e2e fake CLIs included |
| `npx tsx desktop/scripts/check-package.ts` | Check the packaged app in `desktop/release/` as a release is checked: its fuses, its resources, its platform icons (runtime PNGs in `app.asar`, macOS `icon.icns` + `Info.plist`, Windows `resources/icon.ico` + embedded PE `RT_GROUP_ICON` with DIB `<256` / PNG `256` + live Win32 `LoadImageW`/`PrivateExtractIconsW` rendering, Linux hicolor icon set + `desktopName`), no `github_pat_` token in the server's files nor as text in the app's, the repository and the token (encoded) that `RELAY_UPDATES_REPO` and `RELAY_UPDATES_TOKEN` name in its own environment (give it the build's), and its own `--smoke-test`, in which the e2e fake CLIs answer a question (on Linux, under `xvfb-run`); on Windows with `RELAY_CHECK_WSL=1`, also `--smoke-test-wsl`, with its server in WSL2 (a distribution of the check's own, Ubuntu and Node.js downloaded, removed after; it also checks that edit mode is refused in Windows' AppData spelled in lower case and by its short name, and that interop is off there and `cmd.exe` does not start). Each passes only with its report written |

`npm run desktop:dist` refuses to start while a Harness Relay runs from `desktop/release/`: quit it first, or build with `-- --output <folder>`. To try a build apart from your own data, see "To try it apart from your own data" in the [developer guide](../docs/developer-guide.md#the-desktop-app).

## What is where

```
src/main.ts          the window, the tray menu, updates, its own check (--smoke-test) and the app's life;
                     the only file that imports electron
src/supervisor.ts    starting, watching and stopping the server; sign-in links and how many conversations
                     have agents at work
src/env.ts           the login shell's environment (Windows': at a restart), the server's environment, and fresh-install ~/harnessrelay/chats creation
src/wsl.ts           on Windows, the server in WSL2 by default: the app's own distribution (HarnessRelay) set up,
                     guided elevated install/update (`wsl --install --no-distribution`, `wsl --update`) and auto-apply,
                     the server copied in and run there through wsl.exe, its messages over stdio, Windows' paths
src/wslMigrate.ts    first-time native Windows → WSL2 data migration: copies relay.db, rewrites Windows paths to /mnt/…,
                     encrypts Windows Credential Manager secrets under a fresh secrets.key, and copies portable folders
src/wslBridge.ts     Windows-side authenticated reverse loopback bridge client: connects into WSL2 over localhost forwarding
                     so WSL2 NAT mode can reach local model servers and HTTP MCP servers bound to Windows' 127.0.0.1
src/selftest.ts      what the app needs of the server over HTTP (smoke.ts and --smoke-test)
src/update.ts        updates to GitHub's newest release, switching once no conversation has agents at work
src/rollback.ts      keeps a recoverable snapshot of the previous version and database before each update, and executes rollback across macOS, Linux, and Windows (offline cache or signed installer download)
src/updateSource.ts  where the app downloads its updates from (RELAY_UPDATES_REPO, RELAY_UPDATES_TOKEN at build time),
                     and the Release workflow's checks that the repository can be read before anything is built,
                     that the installers were built with them and that an app can download the copies
src/traymenu.ts      the tray menu while it is open
src/lifecycle.ts     its decisions without Electron, and the window's guards
src/displayPicker.ts what a meeting's getDisplayMedia gets: macOS's own picker on macOS 15 and later, else the app's
                     own picker of screens and windows; the system's audio (loopback) beside the video
src/proactiveCapture.ts Labs Proactive host capture: desktopCapturer thumbnails, 64x36 grayscale MSE diff, powerMonitor
                        idle/sleep/battery guards, macOS screen-permission pre-check, Wayland ambient block, excluded windows
src/proactiveToast.ts Labs Proactive floating companion toast: sandboxed focusable:false data: card with strict CSP,
                      safeJson escaping, hover-to-hold timer, and page-title-updated feedback events
../src/server/tailscale.ts  sharing with the tailnet (tailscale serve)
src/autostart.ts     open at login on Linux
src/prefs.ts         desktop.json: keep-awake (on by default), open-at-login initialization marker, the port, the window's size, the tailnet name, the language, where the server runs, and the fallback default folder
src/profile.ts       the window's browser folder, kept from agents
src/log.ts           the server's log
src/manifest.ts      the app folder's package.json
src/i18n.ts          the menus' and dialogs' words, in both languages, in the one the chat in the window shows
src/icons.ts         the app, window, and tray icons (multi-resolution Windows ICO with DIB <256 and PNG 256, Linux hicolor set, macOS template/ICNS inspection, PE icon inspection)
scripts/build.ts     bundles the server and the app into build/ (RELAY_VERSION for a release, else a -dev build;
                     RELAY_UPDATES_REPO and RELAY_UPDATES_TOKEN for where it downloads its updates; it writes
                     build/update-source.txt, their fingerprint, for the Release workflow)
scripts/dist.ts      npm run desktop:dist (electron-builder)
scripts/smoke.ts     the bundled server run as the app runs it; parent-port.mjs stands in for Electron's parentPort
scripts/check-package.ts, scripts/packaged.ts   the packaged app's checks
electron-builder.yml the installers; entitlements.mac.plist and macos/ (the microphone's reason in each language);
                     nsis/installer.nsh (copies a per-install versioned icon.ico, refreshes existing Windows shortcuts—Desktop, OneDrive-split local Desktop, Start Menu, Taskbar pin—and Apps & Features DisplayIcon to bust the Shell icon cache, and flushes Explorer via SHChangeNotify + ie4uinit -show)
```

The server's side of the app is `src/server/parent.ts` (the messages over Electron's `parentPort`, or in WSL2 over the server's stdin and stdout: listening, sign-in links, busy, shut down, updates, Windows WSL2 status/setup, WSL2 loopback bridge handshake, live Tailscale phone-address lookup, and in WSL2 Windows' folder dialog), `src/server/updates.ts` (updates in the chat), `src/server/desktopWsl.ts` (Windows WSL2 guided setup in Settings and New chat), and `src/server/wslHostBridge.ts` (WSL2-side authenticated Windows loopback bridge).

The app preview lives in a separate frame inside the chat window. In `src/lifecycle.ts`, `guardContents()` permits a subframe redirect within its current origin. It blocks cross-origin subframe redirects and keeps them from opening the system browser. Main-frame navigation follows the window’s existing rules. The packaged smoke test starts a static preview through the server, checks the assigned origin and stops it. [Preview architecture](../docs/architecture.md#app-previews)

## Tests and checks

- **Unit tests.** Everything here but `main.ts` runs without Electron and is tested from the root `test/` with the rest (`npm test`): `desktop-app.test.ts`, `desktop-env.test.ts`, `desktop-rollback.test.ts`, `desktop-supervisor.test.ts`, `desktop-tailscale.test.ts`, `desktop-traymenu.test.ts`, `desktop-update.test.ts`, `desktop-wsl.test.ts`, `desktop-wsl-migrate.test.ts`, `wsl-bridge.test.ts`, and `parent.test.ts` for the server's side. Keep `electron` imports in `main.ts` only, so they can be.
- **The bundled server** (`scripts/smoke.ts`) and **the packaged app** (`scripts/check-package.ts`, which runs the app's own `--smoke-test`). In both, a team of the end-to-end tests' fake `claude`, `codex` and `grok` ([`e2e/fake-cli/`](../e2e/fake-cli/)) answers a question, so the server finds each CLI, speaks its protocol and streams the reply; the real CLIs are never started. CI ([`ci.yml`](../.github/workflows/ci.yml)) typechecks the app, builds it, runs `smoke.ts`, and packages it for Linux and Windows, with a made-up token for its updates, and runs `check-package.ts`; the [Release workflow](../.github/workflows/release.yml) runs both on each system before it publishes. The Release workflow also checks the app's updates: first, in a job of its own, that the write token is set and that the read token is not it, with a warning when both belong to one account or GitHub does not say whose they are; before anything is installed, the update source (the repository's name, a fine-grained read token, and that an app built with them could read the repository's releases); before the copies are published, that every installer was built with this run's repository and token (their fingerprints); and after them, before the release itself, that an app can download the copies. What the app's own checks do is in the [developer guide](../docs/developer-guide.md#the-desktop-app), and the Release workflow's in [Releasing](../docs/developer-guide.md#releasing).
- Run `npm run desktop:typecheck` before you commit a change here (see [AGENTS.md](../AGENTS.md)).

## Gotchas

- **Starting it on macOS.** Start an installed or packaged Harness Relay with `open -a "Harness Relay"`, or `open -n "<path>/Harness Relay.app" --args <flags>` for another copy or flags (`--env NAME=value` for a variable), never by running `Contents/MacOS/Harness Relay` from a shell. Started that way, macOS 26 files its menu-bar icon under the app the shell runs in (a terminal, Codex, Claude…) for good, and hides it whenever that app is switched off in System Settings → Menu Bar → Allow in the Menu Bar: switching Harness Relay's own row on does not bring it back (a maintainer's Mac lost it so after Codex had started the app). Control Center's log says "Moving host to blocked list" (`log show --predicate 'process == "ControlCenter" AND category == "appStatusItems"'`); the filing is in `trackedApplications` of `~/Library/Group Containers/group.com.apple.controlcenter/Library/Preferences/group.com.apple.controlcenter.plist`, readable with Full Disk Access only. `--smoke-test` makes no tray icon, so `check-package.ts` may start the app directly.
- **A new build beside a running one.** Opening a new build while another Harness Relay runs only brings the running one forward.
- **Electron cannot run as Node.** The app's Electron may not run as Node (its fuses), so Harness Relay's own sandbox host runs on the Node.js 22.12 or later on the login shell's `PATH` (`hostNode()` in `src/server/relaySandbox.ts`); without one, the open agents work only with full access. A file the server runs or hands to a CLI apart from `server.mjs` (like `relaySandboxHost.mjs` and `piGate.js`) must be written next to it by `scripts/build.ts`, and checked by `scripts/smoke.ts` and `scripts/check-package.ts`.
- **The keyring module.** electron-builder leaves out a `node_modules` folder at the top of an `extraResources` folder, so the keyring module the server needs is listed as an entry of its own in `electron-builder.yml`.
- **The server's environment.** The app passes the server its own environment (`src/env.ts`): `PORT` and `HOST` from the user's shell are ignored, and `RELAY_WEB_DIR` points at the app's copy of the UI.

## Releases and updates

Releases are made only by the Release workflow, run by hand: it builds the installers for macOS (Apple Silicon), Windows and Linux (x64 and Arm64), checks them and publishes them, and a copy of each for the app's updates in a repository of their own. See [Releasing](../docs/developer-guide.md#releasing). The app updates itself to the newest release ([user guide](../docs/user-guide.md#versions)), downloading its copy from `Agentic-System-Lab/harness-relay-updates`, or the repository `RELAY_UPDATES_REPO` names when it is built, with the token `RELAY_UPDATES_TOKEN` gives for a private one (it goes into the app, where anyone can read it), and the installer itself where the copy cannot be had; built with the website's download mirror (`MIRROR`), from there first, counted on GitHub against the copy as before, and from GitHub whenever the mirror cannot give it; see [the desktop app](../docs/developer-guide.md#the-desktop-app) and, for the workflow's `UPDATES_REPO` variable and `UPDATES_READ_TOKEN` secret, [Releasing](../docs/developer-guide.md#releasing). The installers' names must stay in step with `site/assets/downloads.js` (`INSTALLERS`, `UPDATE_INSTALLERS`).

Dependabot opens a pull request for each newer Electron (`.github/dependabot.yml`); a new major is merged only once the app was built, packaged and checked on each system. The security watch (`.github/workflows/security-watch.yml`) opens an issue once the app's Electron is no longer supported, or the Node.js the app sets up in WSL2 is behind a security release.

## Related docs

- [User guide → Desktop app](../docs/user-guide.md#desktop-app): installing it, the window, the tray menu, updates and troubleshooting.
- [Developer guide → The desktop app](../docs/developer-guide.md#the-desktop-app): how it runs, building, the checks, fuses, signing and the installers.
- [Architecture → Desktop app](../docs/architecture.md#desktop-app): the process, signing in, the environment, the tailnet, the window and updates.
- [Developer guide → Releasing](../docs/developer-guide.md#releasing): the Release workflow and the version rules.
- [Use it from your phone → With the desktop app](../docs/remote-access.md#with-the-desktop-app): checking the Tailscale installation, sharing privately and opening phone pairing in **Open on another device** from the tray menu.
- [OS sandboxes by platform](../docs/sandboxing.md) and [Architecture → Security](../docs/architecture.md#security): what agents may not read, the window's sign-in included.
- [Contributing](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md): the rules for every change.
