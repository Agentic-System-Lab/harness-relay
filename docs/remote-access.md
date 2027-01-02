**English** | [繁體中文](remote-access.zh-TW.md)

# Use it from your phone (Tailscale)

Harness Relay runs on one computer: the agents, your projects and the CLIs' logins stay there. With [Tailscale](https://tailscale.com) you can open the same chat from your phone, a tablet or another computer, wherever you are, without opening it to your local network or the internet.

```mermaid
flowchart LR
  P["Phone or tablet<br/>(Tailscale app)"] -- "HTTPS, inside your tailnet" --> S["tailscale serve<br/>(on the computer)"]
  S -- "http://127.0.0.1:8787" --> R["Harness Relay"]
  R --> A["claude · codex · grok · agy · copilot · muse<br/>opencode · goose · cline · openhands · pi"]
```

The server stays bound to `127.0.0.1`. `tailscale serve`, on the same computer, takes the requests that come in from your tailnet and passes them on. So:

- only devices in your tailnet can reach it;
- the connection is HTTPS with a real certificate, which a phone's browser requires before it lets a page use the microphone (for [voice input](user-guide.md#voice-input)).

## What you need

- **The computer that runs Harness Relay**, set up as in the [user guide](user-guide.md#1-install-and-start), with the agent CLIs installed there (you can sign them in from the phone later). Any computer that stays on will do: your Mac, or a Linux machine such as a home server or an NVIDIA DGX Spark.
- **Tailscale on that computer and on the phone**, signed in to the same tailnet (on iOS and Android, the Tailscale app). On a Mac, if the `tailscale` command is missing, install it from the Tailscale app's settings (CLI integration).
- **MagicDNS and HTTPS certificates** turned on in the Tailscale admin console (**DNS** page). If HTTPS is off, the first `tailscale serve` prints a link that turns it on.

In the computer’s sidebar, **Open on another device** (at the top right of Home with the sidebar collapsed) opens the pairing controls at the top of the **Open on another device** card, in **Settings → Notifications**. **Phone connected** means a signed-in phone browser has Harness Relay open in front. When the phone locks or loses its connection, **Phone paired** means it can return without pairing again.

<img src="media/mobile-sidebar-en.png" alt="The Connect your phone and Settings rows in the desktop sidebar" width="267">

## With the desktop app or Settings on this computer

Open **Settings → Notifications → Open on another device** on the computer (or choose **Share with your phone (Tailscale)…** in the desktop app’s menu). The card walks through the two computer-side Tailscale steps first, with live status badges so you know both are finished before generating a phone QR code:

1. **Step 1 — Install and sign in to Tailscale**: download and install Tailscale on this computer (on a Mac, the Tailscale app is enough) and sign in to your Tailscale account. Click **Check again** once connected.
2. **Step 2 — Click “Set up Tailscale on this computer”**: Harness Relay configures persistent background sharing (`tailscale serve --bg`), verifies afterward that `tailscale serve status --json` confirms a top-level background rule (upgrading any temporary foreground share so it survives computer restarts), remembers this computer's `.ts.net` hostname automatically (in `desktop.json` for the desktop app and `app_settings` for standalone `npm start`), and enables **Open at login** in the desktop app.
3. Once both steps show ready, expand **Need Tailscale on your other device?** if the phone still needs Tailscale and scan the download code with the phone camera, signing in to the same account.
4. Click **Sign in another device** on the computer and scan the new sign-in QR code. It contains the actual shared HTTPS address and a single-use sign-in code valid for ten minutes.
5. For lock-screen notifications, follow [Add it to the home screen](#4-add-it-to-the-home-screen), enable notifications and send a test.

<img src="media/mobile-pairing-guide-en.png" alt="Phone pairing and the home screen guide in one Settings card on the computer" width="640">

- **The first time**, if Serve or HTTPS is not enabled for your tailnet yet, Harness Relay shows Tailscale's approval link (and the desktop app opens it in your browser). Allow it there, then click **Set up Tailscale on this computer** (or choose **Share with your phone**) again.
- **On Linux**, if Tailscale does not let your user change its settings, the card shows the one command to run once with a Copy button: `sudo tailscale set --operator=$USER`.
- **The tailnet name** is saved automatically when setup succeeds, so you never set `RELAY_ALLOWED_HOSTS` yourself (and both the desktop app and standalone `npm start` keep allowing that `.ts.net` host after restarting the computer). When generating the sign-in QR code, the server asks the desktop app for the live Tailscale Serve address, so on Windows with WSL2 the app queries Windows' Tailscale directly.
- **What the computer already shares stays.** The app shares on HTTPS port 443, unless another service is shared there: then on 8443, or 10000, and the address it shows has that port (`https://my-computer.tail1234.ts.net:8443`). If all three are taken, share it by hand as in step 1, with another `--https` port. If the app cannot read what the computer shares (`tailscale serve status` fails or does not answer), it shares nothing and says so, rather than risk taking over a port or Funnel.
- **Signing in the phone** works as with `npm start`: see [step 3](#3-open-it-on-your-phone).
- **On a Mac**, the Tailscale app is enough: the desktop app uses it when the `tailscale` command is not installed.
- To keep it reachable, see [Keep it running](#keep-it-running).

## 1. Share the server with your tailnet

On the computer that runs Harness Relay:

```bash
tailscale serve --bg 8787
```

It prints the address your devices will use, for example:

```
Available within your tailnet:

https://my-computer.tail1234.ts.net/
|-- / proxy http://127.0.0.1:8787
```

- **Once is enough.** With `--bg` the sharing stays on after the command returns, and comes back by itself after the computer or Tailscale restarts.
- **The first time**, if Serve or HTTPS is not enabled for your tailnet yet, the command prints a link. Open it, allow it, and run the command again if it has stopped.
- **On Linux**, if it answers *Access denied*, run it with `sudo`. Or run `sudo tailscale set --operator=$USER` once, so that your user may change Tailscale's settings without `sudo`.
- **Another port:** if you start Harness Relay with another `PORT`, use that port here.

`tailscale serve status` shows what is shared.

## 2. Start Harness Relay with that name

To block DNS rebinding, the server answers only requests addressed to `localhost` or `127.0.0.1`. Add the name from step 1, without `https://` or the trailing `/` (or click **Set up Tailscale on this computer** in **Settings → Notifications → Open on another device**, which saves it in the server's settings automatically):

```bash
RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net npm start
```

In Windows PowerShell:

```powershell
$env:RELAY_ALLOWED_HOSTS="my-computer.tail1234.ts.net"
npm start
```

Put several names in one list, separated by commas. On the computer itself, http://127.0.0.1:8787 keeps working. Use `npm start` (the built UI and the API on one port), not `npm run dev`.

With [Docker](docker.md), put the name in the `.env` file beside `compose.yaml` instead (`RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net`) and run `docker compose up -d`; `tailscale serve` runs on the machine, not in the container ([Run it with Docker → From another computer](docker.md#from-another-computer)).

## 3. Open it on your phone

Turn Tailscale on in the phone and open the address from step 1, for example `https://my-computer.tail1234.ts.net`. The first time, it shows the sign-in page: on the computer, open **Settings → Notifications → Open on another device → Sign in another device**, and on the phone paste its link or type its code under **Paste the link or code**, then press **Continue** (or open the link there). The chat, **Settings** and voice input then work as they do on the computer, in a layout made for small screens.

- **Working directories** are folders on the computer, not on the phone.
- **Files the agents make** (a PDF, slides, a spreadsheet…): tap the link in the reply, or **Download** in **Files**, and the file is saved on the phone: on an iPhone or iPad in the Files app under **Downloads** (Safari may ask first), on Android in **Downloads**.
- **Signing in an agent** from the phone: pick a method that shows a link or a code. Codex's *ChatGPT browser sign-in* and Grok's *xAI browser sign-in* open a browser on the computer, not on the phone; switch to *ChatGPT device code* or *xAI device code* instead. Antigravity's *Google account* shows its link instead of opening a browser, so it works from the phone too: open its link on the phone, sign in to Google, and paste the code the page shows (or the page's whole address) back into the box. Copilot's *GitHub account (device code)* shows GitHub's link and a code: open the link on the phone and enter the code. And so does Muse Code's *Meta account*: open its link on the phone, sign in to your Meta account, and check that the page shows the code under the link (not tried with a real Meta account).
- **Conversations keep running** on the computer when the phone locks or you close the page. When you come back, the page reconnects and catches up.
- **Voice input**: allow the microphone when the browser asks. The recording goes to the computer, which turns it into text; it is never sent anywhere else.

With `npm start`, complete steps 1 and 2, then generate the phone QR code from Settings on the computer. The server looks up the currently shared Tailscale address and port. If the connection drops after you send a task, retry the same draft in the same tab. The computer recognizes the retry. When you return from a notification or unlock the phone, approval buttons wait for the computer’s latest state.

### App previews

On the computer running Relay, previews use a fresh `p-….localhost` hostname on the Relay server’s port. From a phone, `localhost` points at the phone. To use **Preview app** remotely, use HTTPS for the chat and open **Settings → Advanced → Remote app previews**. The fastest private path is **One-click auto setup** (**DuckDNS** free, or **Cloudflare** with your own domain): enter your domain and API token and click **Set up automatically** — Relay points wildcard DNS strictly to this computer’s private Tailscale IPv4 (`100.64.0.0/10`, never exposed to the public internet), obtains and auto-renews a real wildcard Let’s Encrypt certificate via pure-Node ACME v2 DNS-01 (storing tokens and private keys encrypted in `SecretStore`, never given to agents), and starts a built-in preview-only HTTPS listener (default port `8444`) with no external proxy required. You can also switch to **Manual domain** (or set `RELAY_PREVIEW_DOMAIN` before starting Relay) and provide your own wildcard DNS, wildcard TLS certificate, and Host-preserving reverse proxy without rewriting HTML responses (for example, disable Cloudflare Web Analytics / RUM auto-injection and Rocket Loader on the preview domain; Relay also sends `Cache-Control: no-store, no-transform` so compliant proxies leave preview pages untouched). Either way, click **Test 3-step setup** in Settings to verify wildcard DNS, wildcard TLS validity, and Host-preserving reachability back to Relay, then reload the browser tab so the page picks up the updated `Content-Security-Policy` `frame-src` header. Use a domain separate from the chat’s login domain and limit access to the intended network. Remote HTTPS previews require their own partitioned cookie. If the panel asks you to verify the preview, allow partitioned cookies for the embedded page and reopen it. On the local computer, WebKit can use the redeemed preview’s secret loopback hostname for requests the browser marks as same-origin and sends directly over loopback. You can use Relay on its own computer while remote DNS or TLS is unavailable. The standard single-host Tailscale Serve setup covers the chat only.

## 4. Add it to the home screen

An icon on the home screen, Harness Relay's three dots, opens the chat with one tap. It only works while Tailscale is on in the phone and the computer can be reached.

In Harness Relay, open **Settings → Notifications → Open on another device** for an illustrated walkthrough. Pick iPhone or Android to see where to tap. [Apple’s iPhone guide](https://support.apple.com/guide/iphone/iphea86e5236/ios) · [Google’s Android guide](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid).

<img src="media/mobile-home-screen-en.png" alt="The Android home screen guide as it appears on a phone" width="320">

### iPhone and iPad (Safari)

1. Open the address in Safari and sign in by scanning the QR code (or entering the code).
2. Tap **Share** (if you don't see it, tap **⋯** first), then **Add to Home Screen**. You may have to scroll down the list.
3. If you see **Open as Web App**, keep it on. Change the name if you like, and tap **Add**.

The icon opens Harness Relay as a web app: full screen, without Safari's address bar, with its own place in the app switcher. On iOS / iPadOS 17.2 and later (and macOS Safari **Add to Dock**), Safari copies your HTTPS session cookie into the Home Screen web app without `localStorage`; when the web app first opens over HTTPS, Harness Relay automatically exchanges that inherited `__Host-` session cookie for an independent Home Screen session (`POST /api/auth/restore`) without asking for a new code or signing Safari out. Other client-only preferences (like the guided tour or language override) start fresh in the web app. Chrome and Edge on iOS have **Add to Home Screen** in their share menu too.

### Android (Chrome)

1. Open the address in Chrome.
2. Tap **⋮** at the top right, then **Install app**. Depending on the version of Chrome it may be called **Add to home screen** or **Install and create shortcut**.
3. Tap **Install**. Chrome may also offer it by itself, in a bar at the bottom of the page.

Installed this way, Harness Relay opens as its own app, without Chrome's address bar, and shows up with your other apps. If Chrome offers only **Create shortcut** (for example on an `http://` address), the shortcut opens the page in Chrome; you can tell it by the small Chrome logo on its icon. Samsung Internet has the same under its menu: **Add page to → Home screen**.

### Notifications on the phone

To hear when agents finish or need you with the phone in your pocket, open **Settings → Notifications** on the phone (on an iPhone or iPad, in the icon on the home screen: Safari's own tabs get no notifications) and turn on **Show notifications**. The phone then gets push notifications even when Harness Relay is closed or the phone is locked, while the computer runs Harness Relay and reaches the internet; Tailscale need not be on in the phone for them, only to open the chat. See [Notifications and sound](user-guide.md#notifications-and-sound).

### Check the flow on your phone

Try this once on an iPhone Home Screen app and once in Android Chrome. Send a task that asks for approval and produces a file. Lock the phone, wait for the notification that you are needed, then tap it, review the request, approve and open the downloaded file. Repeat, answering on the computer before tapping the phone notification. The phone should show the decision already made. Switch from Wi-Fi to mobile data during a send. If delivery is unconfirmed, retry the same draft and check that only one task appears. Put the computer to sleep, then wake it and check that the phone shows the current conversation again.

## 5. Browse AgentsView too (optional)

If you send conversations to [AgentsView](user-guide.md#members-work-history-the-clis-own-folder-and-agentsview), you can browse it from the phone as well. It stays on `127.0.0.1` too, and `tailscale serve` shares it on a port of its own. These steps assume the setup from the user guide: AgentsView's data in `~/.relay-agents/agentsview`, listening on port 9999.

1. Share AgentsView with your tailnet, on HTTPS port 9999:

   ```bash
   tailscale serve --bg --https=9999 9999
   ```

   It answers at the same name as Harness Relay, on that port: `https://my-computer.tail1234.ts.net:9999`.
2. Tell AgentsView that address. Without it, AgentsView shows its page but refuses its own requests (*403*), so the page stays empty. Add this line at the very top of `~/.relay-agents/agentsview/config.toml`, above the `[agents.…]` sections:

   ```toml
   public_url = "https://my-computer.tail1234.ts.net:9999"
   ```

3. Restart AgentsView, with the same `AGENTSVIEW_DATA_DIR` as when you started it (see the [user guide](user-guide.md#members-work-history-the-clis-own-folder-and-agentsview) for Windows):

   ```bash
   AGENTSVIEW_DATA_DIR=~/.relay-agents/agentsview agentsview serve stop
   AGENTSVIEW_DATA_DIR=~/.relay-agents/agentsview agentsview serve --port 9999 --background
   ```

   The sharing comes back by itself after a restart of the computer; AgentsView doesn't, so start it again then.
4. Open `https://my-computer.tail1234.ts.net:9999` on the phone. You can add it to the home screen like Harness Relay.

In **Settings → Advanced → Members' work history → AgentsView**, keep `http://127.0.0.1:9999` as the address: Harness Relay sends the conversations from the computer itself. Enter the tailnet address (`https://my-computer.tail1234.ts.net:9999`) under **Address to open it**, so that **Open AgentsView** opens it, on the phone too.

## Keep it running

Your phone can reach Harness Relay only while the computer is awake and the server is running.

With the desktop app, **Open at login** and **Keep this computer awake while running** are on by default for new installs (you can check or toggle them in its menu): it starts again after a restart, and the computer stays awake while it runs. The rest of this section is for `npm start`.

### macOS

Start it with `caffeinate -i`, which keeps the Mac from going to sleep while the server runs:

```bash
RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net caffeinate -i npm start
```

A MacBook still goes to sleep when you close its lid, unless it is connected to power and an external display.

### Linux server (systemd)

On a machine you reach over SSH, such as a home server or a DGX Spark, run Harness Relay as a systemd user service, so it starts with the machine and restarts if it stops. This example assumes the repository is in `~/harness-relay`. Create `~/.config/systemd/user/harness-relay.service`:

```ini
[Unit]
Description=Harness Relay
After=network-online.target

[Service]
WorkingDirectory=%h/harness-relay
Environment=PORT=8787
Environment=RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net
# systemd does not read your shell profile. Paste the output of `echo $PATH` here,
# so the server finds node and the agents' commands: claude, codex, grok, agy, copilot, muse,
# and the open-source agents' opencode, goose, cline, openhands and pi (often in
# ~/.local/bin, or where npm, Homebrew or uv put them).
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=%h/harness-relay/node_modules/.bin/tsx src/server/index.ts
# Stop only the server: it stops the agents' processes itself.
KillMode=mixed
TimeoutStopSec=20
# A stop by SIGTERM is a clean stop, not a failure.
SuccessExitStatus=143
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

Below full access, the agents' commands run in sandboxes that on Linux need programs of their own: Claude Code's needs `bubblewrap` and `socat`; Codex's uses `bubblewrap` (the copy it ships with when none is installed; installing it is recommended); Grok's needs `bubblewrap` (and kernel 5.13 or later); Muse Code's brings its own; Copilot's needs bubblewrap 0.5 or later, slirp4netns, util-linux 2.35 or later, iproute2, iptables, `/dev/net/tun` and unprivileged user and network namespaces (without them every command it runs fails; with them its commands cannot reach services on the server's own loopback); and Harness Relay's own, which the open-source agents run in, needs `bubblewrap`, `socat` and `ripgrep`. So run `sudo apt-get install bubblewrap socat ripgrep` (and `slirp4netns iproute2 iptables` for Copilot), and on Ubuntu 23.10 or later add the AppArmor profile in [OS sandboxes by platform](sandboxing.md#on-linux) (for Copilot, only lifting the restriction was tried: see [Linux](sandboxing.md#linux)). Antigravity (`agy` 1.6.2 and later) uses its own terminal sandbox on Linux where unprivileged user namespaces work (without them, or on older `agy`, it falls back to asking you before each command, or refusing when the chat refuses automatically). The service finds these programs on the same `PATH`.

Then start it, and let it run while you are logged out:

```bash
systemctl --user daemon-reload
systemctl --user enable --now harness-relay
sudo loginctl enable-linger $USER
```

| Command | What it does |
| --- | --- |
| `systemctl --user status harness-relay` | Show whether it is running |
| `journalctl --user -u harness-relay -f` | Follow its log |
| `systemctl --user restart harness-relay` | Restart it (after an update, or after you change the unit file and run `systemctl --user daemon-reload`) |
| `systemctl --user disable --now harness-relay` | Stop it, and don't start it at boot |

To update, in `~/harness-relay`:

```bash
git pull
npm install
npm run build
systemctl --user restart harness-relay
```

A restart stops any agent turn that is running, so update when no conversation is replying.

On a server:

- **Port already taken:** if another program already uses port 8787, set another `PORT` in the unit file and share that port in step 1.
- **Signing in the CLIs:** sign in from **Settings** in the browser (with a device code or a link), or over SSH with each CLI's own login command. Antigravity opens no browser on the server in Harness Relay's sign-in: open its link on any device and paste the code back (or give it a Gemini API key, on its card or as `GEMINI_API_KEY` below). Copilot's device code works the same way, but Copilot keeps its token in the system's credential store, which a machine without a desktop session usually lacks: there `copilot login` ends with *Login succeeded, but the token was not saved…*, and Harness Relay shows that sign-in as failed. Set `"storeTokenPlaintext": true` in the account's Copilot `settings.json` (`~/.copilot/settings.json`, or the one in the account's folder) and sign in again, or use a GitHub token instead (`COPILOT_GITHUB_TOKEN`, a fine-grained one with the "Copilot Requests" permission). Muse Code's neither: open its link on any device and check the code.
- **API keys:** a machine without a desktop session usually has no Secret Service, so API keys saved in Settings are kept in `data/relay.db`, encrypted with the key in `data/secrets.key`, which Harness Relay makes at its first start (see [API keys](user-guide.md#api-keys-optional)). To keep that key out of the data folder (and its backups), make one once (`openssl rand -base64 32 > /etc/harness-relay/secrets.key`, readable by root only) and hand it to the service as a credential: `LoadCredential=secrets.key:/etc/harness-relay/secrets.key` and `Environment=RELAY_SECRETS_KEY_FILE=%d/secrets.key` in the unit file (`%d` is the service's credentials folder; with `ProtectSystem` or a different user, systemd still gives it the file). Move an existing `data/secrets.key` there instead of making a new one, or the keys saved with it have to be set again. To keep keys off the disk altogether, add `Environment=ANTHROPIC_API_KEY=…`, `XAI_API_KEY`, `GEMINI_API_KEY` (Antigravity's) or `COPILOT_GITHUB_TOKEN` (Copilot's) or `META_API_KEY` (Muse Code's) to the unit file instead.

## Security

- **Only browsers you signed in can use it**, with the permissions the agents have on that computer; every device in your tailnet can still reach its sign-in page. If other people share your tailnet, also use Tailscale's [access controls](https://tailscale.com/kb/1018/acls) so that only your own devices can reach that computer. Sign out a phone you no longer use in **Settings → Advanced → Signed-in browsers**.
- **Don't use `tailscale funnel`.** It publishes the page to the whole internet.
- **Don't start the server with `HOST=0.0.0.0`** to reach it over your Wi-Fi. Anyone on the same network could then drive agents with write access, over plain HTTP, and the phone's browser would not allow the microphone.
- **Your machine's name becomes public.** With HTTPS certificates on, Tailscale records the full name of each machine that gets a certificate (`my-computer.tail1234.ts.net`) in public Certificate Transparency logs. Don't use a machine name you want to keep private.
- **AgentsView has no login either** (Harness Relay's updates need it that way), and every device in your tailnet can browse every session in it and remove them from its list. The same access controls cover it.
- **To stop sharing:** `tailscale serve --https=443 off`, and `tailscale serve --https=9999 off` for AgentsView. (`tailscale serve reset` removes everything the computer shares, including other services.)

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| The page opens but nothing loads, and errors say *Forbidden host* or *Forbidden origin* | `RELAY_ALLOWED_HOSTS` doesn't match the address you opened. Use the exact name from `tailscale serve status`, without `https://`, and restart Harness Relay. |
| The address doesn't open at all | Check that Tailscale is on in the phone and signed in to the same tailnet as the computer (the Tailscale app can switch between accounts), that the computer is awake, and that `tailscale serve status` on the computer still shows the address. |
| *Access denied* from `tailscale serve` on Linux | Run it with `sudo`, or run `sudo tailscale set --operator=$USER` once. |
| The desktop app says *Tailscale was not found* | Install Tailscale on the computer and sign in. On Linux, the app looks for `tailscale` on your shell's `PATH` and in `/usr/bin`, `/usr/sbin` and `/usr/local/bin`; on Windows, on `PATH` and in `Program Files\Tailscale` and `Program Files\Tailscale IPN`. |
| The desktop app says it could not read what this computer shares | `tailscale serve status --json` failed or did not answer in time, so the app shared nothing. Check that Tailscale runs and is signed in (`tailscale status`), then choose **Share with your phone** again, or share by hand as in [step 1](#1-share-the-server-with-your-tailnet). |
| Another program's page or certificate shows up | Another program on the computer listens on port 443 and answers when nothing is shared. Check `tailscale serve status`: if the address is gone, run step 1 again. If it is listed and the other program still answers, share on another port: `tailscale serve --bg --https=8443 8787`, then open `https://my-computer.tail1234.ts.net:8443` (`RELAY_ALLOWED_HOSTS` stays the same). |
| AgentsView's page opens on the phone but stays empty | Its requests are refused because `public_url` doesn't match the address you opened. Check the line at the top of `~/.relay-agents/agentsview/config.toml` (the exact address, with `https://` and `:9999`), then restart AgentsView. |
| An agent shows *Command not found* only when it runs as a service | The service's `PATH` doesn't include that CLI. Find it with `command -v claude` (or `codex`, `grok`, `agy`, `copilot`, `muse`, `opencode`, `goose`, `cline`, `openhands`, `pi`), add its folder to `Environment=PATH=` and restart. |
| 🎙 says the microphone is not available on the phone | Open the `https://` address, not an `http://` one. Allow the microphone for this site in the browser, and in the phone's settings for that browser. |
| The home-screen icon opens a blank or error page | Turn Tailscale on in the phone, then open the icon again. |
| **Show notifications** cannot be turned on on an iPhone or iPad | Open Harness Relay from its icon on the home screen (step 4), not in Safari, on iOS 16.4 or later. If it says notifications are blocked, allow them for Harness Relay in the phone's **Settings → Notifications**. |
| No notifications arrive on the phone while it is locked | Press **Send a test notification** on the phone. If it says the push service did not take it, turn **Show notifications** off and on again. Check that the computer running Harness Relay is awake and online, and that notifications for the browser (or the home-screen app) are allowed in the phone's settings and not held back by a Focus mode. |

## External bots (Claude Duet, Grok Bot, OpenAI Dot, Meta Muse)

You can also let always-on personal AI bots connect to Harness Relay over standard **Remote MCP** (`/mcp/external`) and **OAuth 2.1** (PKCE S256 + Dynamic Client Registration), or with a personal Bearer token. The feature is **off by default** in **Settings → Advanced → External bots** (`#/settings/external-bots`) — while off, every `/mcp/external` and `/.well-known/oauth-*` route returns `404` and local usage is completely unaffected.

### How to connect a bot

For a step-by-step illustrated walkthrough (including Tailscale Funnel `:8443` and Cloudflare Tunnel commands, plus outbound HTTPS webhook setup and HMAC-SHA256 verification), see [Connect external bots](https://harnessrelay.app/docs/external-bots/).

1. Open **Settings → Advanced → External bots** (in the same card as **Inbound channels**) and turn on **Enable external bot connections**.
2. Turn on the **Shared public HTTPS tunnel (isolated)** right above in the same card (Cloudflare Quick Tunnel or Tailscale Funnel `:8443` — shared cleanly with Inbound channels with zero port conflict, exposing **only** `/api/channels/:id/ingest`, `/mcp/external`, and `/.well-known/oauth-*` while keeping `/` and `/api/*` private). If you run your own reverse proxy or named Cloudflare Tunnel instead, fill in the optional **Custom public HTTPS origin** override (such as `https://relay.example.com`).
3. Add the **Remote MCP URL** (`https://<your-host>/mcp/external`) as a Custom Connector in your bot:
   - **Claude Duet**: `claude.ai` → **Customize → Connectors → + Add → Add custom connector** → choose **OAuth** (automatic DCR) or paste a personal Bearer token.
   - **Grok Bot**: **Settings → Plugins → Add custom remote MCP server** → complete OAuth 2.1 sign-in (or Bearer token). Optionally add Grok Bot's HTTPS Webhook Trigger URL on that bot's row in Harness Relay to wake Grok Bot automatically when a task finishes or needs you.
   - **OpenAI Dot**: ChatGPT **Plugins / Connectors** → add custom MCP connector → approve OAuth 2.1 in Harness Relay.
   - **Meta Muse**: **Settings → Connectors → Add custom connector** → approve OAuth 2.1 in Harness Relay.
4. Approve the OAuth 2.1 consent prompt in your signed-in Harness Relay browser (`#/external-bot-consent/<id>`). When `/` and `/api/*` are kept private on a split tunnel, `/mcp/external/oauth/authorize` serves a zero-script handoff page with a one-click link to open the approval screen in your private local or tailnet Harness Relay browser.

### Safety and UX isolation

- **Zero clutter**: bot-started chats go into their own collapsible sidebar group (**External Bots** by default) with a quiet source pill, and bot-created projects carry the same subtle source pill on their sidebar header, leaving your regular chats and projects untouched.
- **Projects support**: with `read` scope, bots can inspect any project board (`relay_get_project`), list projects (`relay_list_projects`), poll Ask-the-Project answers (`relay_get_project_ask`), and search projects (`relay_ask_workspace`); with `write` scope, bots can also create bot-owned projects (`relay_create_project`), start bot-owned tasks inside projects (`relay_start_task` with `groupId`, inheriting isolated project-folder worktrees and clamped permissions), ask the project lead (`relay_ask_project`), add bot-attributed board cards (`relay_add_project_card`), and draft review-mode plans or post board messages on projects they created (`relay_plan_project`, `relay_post_project_message`). Sharing worktree changes into a project folder and editing a project's goal remain strictly human-only in Harness Relay UI.
- **Interactive bot-side UI (MCP Apps)**: Harness Relay ships three self-contained, zero-network SEP-1865 MCP App views (`ui://harness-relay/attention.html`, `ui://harness-relay/project.html`, `ui://harness-relay/task.html`). Bot hosts that support MCP Apps render these interactive Harness Relay cards inline (with light/dark sync, tab switching, read-only Refresh, and one-click links back into Harness Relay UI); hosts without MCP Apps automatically fall back to the structured JSON response.
- **Approve for me by default, explicit ceiling & no approval bypass**: external bots default to **Approve for me** (`auto` — sandboxed edits where the lead member pre-approves routine commands and escalates only risky/publish/grant actions), so you are not flooded with approval prompts. You can lower the ceiling to `edit` or `read-only` (with optional automatic refusal for actions beyond the permission) or explicitly opt into `full` after a confirmation prompt. Bots can never raise their ceiling, approve tool calls, send Outbox drafts, read/write secrets, run fixed or interactive commands, or modify human-started chats.
- **Resource protection**: external-bot runs share the global concurrency gate (`external-bot`), obey their own concurrent-run cap (`1–5`) and optional per-task soft USD budget, coalesce repeated approval-wait webhooks, suppress premature planner-handoff notifications, and mute non-urgent webhooks when a Harness Relay browser tab is open in front.
- **Secret redaction & SSRF protection**: all responses and outbound webhooks pass through `redactSecrets()`; webhooks require HTTPS with DNS-pinned SSRF checks (`checkedAddresses()` + `pinnedSend()`, no redirects) and HMAC-SHA256 signatures (`X-Relay-Signature`).

[Settings on desktop](media/external-bots-desktop-en.png) · [Settings on tablet (768px)](media/external-bots-tablet-768-en.png) · [Settings on phone (390px)](media/external-bots-phone-390-en.png) · [Settings on 320px](media/external-bots-phone-320-en.png) · [External Bots sidebar group](media/external-bots-sidebar-en.png) · [OAuth 2.1 consent on phone](media/external-bots-consent-phone-390-en.png) · [Bot-side Project Board MCP App (desktop)](media/external-bots-mcpapp-project-desktop-1280.png) · [Bot-side Attention Digest MCP App (desktop)](media/external-bots-mcpapp-attention-desktop-1280.png) · [Bot-side Task Status MCP App (desktop)](media/external-bots-mcpapp-task-desktop-1280.png)
