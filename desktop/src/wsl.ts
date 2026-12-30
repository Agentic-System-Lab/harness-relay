/**
 * On Windows, the desktop app runs its server in WSL2 by default, in a distribution of its own
 * (`WSL_DISTRO`): there every agent runs in its Linux sandbox, where on Windows itself Claude Code,
 * Grok, Muse Code and the open-source agents have none (docs/sandboxing.md). The window, the tray and
 * the updates stay the app's, on Windows; it reaches the server through WSL's localhost forwarding.
 *
 * - The distribution: Ubuntu 24.04, as `wsl --install` gets it (`--name`, `--location`: WSL 2.4.4 or
 *   later), set up once by a fixed script run as root (`PROVISION_SCRIPT`): the packages the sandboxes
 *   run (so Settings finds nothing missing), a user of its own (`WSL_USER`, the default one, as /mnt/c
 *   is then mounted as theirs), Windows' PATH left out of Linux's (`appendWindowsPath=false`), and
 *   Node.js's own build (`WSL_NODE`, its checksum checked). Then restarted, so that wsl.conf holds.
 * - The server: the app's own copy (resources/server: server.mjs, the web app, sandbox-runtime), put
 *   in the distribution's file system once for each build (`serverKey`, `COPY_SCRIPT`), and run there
 *   on that Node through `wsl.exe` (`wslServerLaunch`), its settings in the environment (WSLENV), never
 *   on its command line. Its data is in the distribution (`WSL_DATA_DIR`): SQLite and the relay
 *   sandbox's sockets want a Linux file system, not Windows' drives.
 * - Talking to it: Electron's parent port does not reach into WSL, so the server takes its stdin and
 *   stdout for it (`RELAY_PARENT=stdio`, src/server/parent.ts): the app's messages are lines of JSON on
 *   its stdin, the server's come back on its stdout behind `PARENT_LINE` (`ParentLines` sorts them from
 *   its log). Its stdin closing (the app gone) stops it. WSL has no folder dialog: the server asks the
 *   app for Windows' own (`pick-folder`), whose paths it gets as WSL reads them (`wslPathOf`).
 * - Where WSL2 cannot run (no virtualization, WSL not installed or too old) or the setup fails, the
 *   server runs on Windows as before, and the app says why (`WslProblem`).
 *
 * Everything here but `spawnWslServer` and `prepareWsl`'s host is pure, for the tests.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { uptime } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { posix, win32 } from 'node:path';
import { PARENT_LINE } from '../../src/server/parent';
import type { DesktopToServer, WslProblem, WslSetupAction } from '../../src/shared/types';
import { powershellTelemetryEnv } from './env';
import type { ServerChild } from './supervisor';

export type { WslProblem, WslSetupAction };

/** The app's own distribution. */
export const WSL_DISTRO = 'HarnessRelay';
/** What it is made from, as `wsl --install --list --online` names it. */
export const WSL_IMAGE = 'Ubuntu-24.04';
/** The oldest WSL whose `--install` takes `--name` and `--location`. */
export const WSL_MIN_VERSION = '2.4.4';
/** The user the server runs as there, the distribution's default. */
export const WSL_USER = 'relay';
export const WSL_HOME = `/home/${WSL_USER}`;
/** Harness Relay's own folder there: the server's copy, and its data. */
export const WSL_ROOT = `${WSL_HOME}/.harness-relay`;
export const WSL_DATA_DIR = `${WSL_ROOT}/data`;
/** Where Node.js's build goes there. */
export const WSL_NODE_DIR = '/opt/harness-relay/node';
/** Bump when `PROVISION_SCRIPT` changes what it sets up: a distribution set up by an older one is set up again. */
export const PROVISION_VERSION = '3';
/** Marker written inside `HarnessRelay` once Docker Engine was set up so subsequent launches auto-start `dockerd`. */
export const WSL_DOCKER_MARKER = '/etc/harness-relay-docker';

/**
 * Ubuntu 24.04 packages required for Chromium (Chrome for Testing and Playwright's Chromium) to run
 * inside Harness Relay's WSL2 distribution: shared libraries, font rendering (Latin, CJK, emoji),
 * and `unzip` for rootless browser archive installation.
 */
export const WSL_BROWSER_PACKAGES: readonly string[] = [
  'unzip',
  'libasound2t64',
  'libatk-bridge2.0-0t64',
  'libatk1.0-0t64',
  'libatspi2.0-0t64',
  'libcairo2',
  'libcups2t64',
  'libdbus-1-3',
  'libdrm2',
  'libexpat1',
  'libgbm1',
  'libglib2.0-0t64',
  'libnspr4',
  'libnss3',
  'libpango-1.0-0',
  'libx11-6',
  'libx11-xcb1',
  'libxcb1',
  'libxcomposite1',
  'libxdamage1',
  'libxext6',
  'libxfixes3',
  'libxkbcommon0',
  'libxrandr2',
  'fontconfig',
  'fonts-liberation',
  'fonts-dejavu-core',
  'fonts-wqy-zenhei',
  'fonts-noto-color-emoji',
];

/**
 * The Node.js the server runs on there: the Node 24 LTS the server is built and tested on (as the
 * app's Electron runs), its archives checked against these SHA-256 checksums from its release's
 * SHASUMS256.txt, whose signature by a Node.js releaser was checked (nodejs/release-keys).
 */
export const WSL_NODE = {
  version: '24.24.0',
  sha256: {
    x64: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
    arm64: 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
  },
} as const;
export const wslNodeUrl = (arch: 'x64' | 'arm64') =>
  `https://nodejs.org/dist/v${WSL_NODE.version}/node-v${WSL_NODE.version}-linux-${arch}.tar.gz`;

// --- Paths -------------------------------------------------------------------------------------

/** The distribution's own folders as Windows reaches them: `\\wsl.localhost\<distro>` (or the older `\\wsl$\<distro>`). */
const DISTRO_SHARE = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$/i;

/**
 * A Windows path as the distribution reads it: a drive's under /mnt/<letter> (WSL's automount, which
 * the app's distribution keeps), the distribution's own share as the path it names; undefined for
 * anything else (another computer's share, another distribution), which it cannot reach.
 */
export function wslPathOf(path: string, distro = WSL_DISTRO): string | undefined {
  let p = path.trim();
  if (p.startsWith('\\\\?\\') && /^[A-Za-z]:/.test(p.slice(4))) p = p.slice(4);
  p = p.replace(/\//g, '\\');
  // A path that climbs (`..`) is no folder Windows' dialog gives: refused rather than resolved.
  if (p.split('\\').includes('..')) return undefined;
  const drive = /^([A-Za-z]):(\\.*)?$/.exec(p);
  if (drive) {
    const rest = (drive[2] ?? '').split('\\').filter(Boolean);
    return posix.join('/mnt', drive[1]!.toLowerCase(), ...rest);
  }
  const share = DISTRO_SHARE.exec(p);
  if (share && share[1]!.toLowerCase() === distro.toLowerCase()) {
    return posix.join('/', ...(share[2] ?? '').split('\\').filter(Boolean));
  }
  return undefined;
}

/** A path in the distribution as Windows reaches it: /mnt/<letter>/… on its drive, the rest through the distribution's share. */
export function windowsPathOf(path: string, distro = WSL_DISTRO): string {
  const p = posix.normalize(path);
  const drive = /^\/mnt\/([a-z])(\/.*)?$/i.exec(p);
  if (drive) return win32.join(`${drive[1]!.toUpperCase()}:\\`, ...(drive[2] ?? '').split('/').filter(Boolean));
  return `\\\\wsl.localhost\\${distro}${p === '/' ? '\\' : p.split('/').join('\\')}`;
}

// --- What wsl.exe says --------------------------------------------------------------------------

/**
 * wsl.exe's own output as text: UTF-16LE unless `WSL_UTF8=1` (which every call here sets, but an
 * older WSL ignores), so the NULs of UTF-16 and a byte order mark are taken out.
 */
export function wslText(out: string): string {
  return out.replace(/^\uFEFF/, '').replace(/\u0000/g, '');
}

/** The distributions `wsl.exe --list --quiet` names. */
export function parseDistros(out: string): string[] {
  return wslText(out)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** WSL's version in `wsl.exe --version`'s output (its first line, whatever language it is in). */
export function parseWslVersion(out: string): string | undefined {
  return /(\d+)\.(\d+)\.(\d+)/.exec(wslText(out))?.[0];
}

/** Whether version `v` is `min` or later. */
export function atLeast(v: string, min: string): boolean {
  const a = v.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/**
 * What a failed `wsl.exe` says is wrong, by its error codes (`Wsl/…/HCS_E_HYPERV_NOT_INSTALLED`),
 * which are the same in every language its words are in.
 */
export function wslProblem(out: string): WslProblem {
  const text = wslText(out);
  if (/HCS_E_HYPERV_NOT_INSTALLED|0x80370102|HV_E_|HCS_E_SERVICE_NOT_AVAILABLE/i.test(text)) return 'virtualization';
  if (/OPTIONAL_COMPONENT|VIRTUAL_?MACHINE_?PLATFORM|0x8004032d/i.test(text)) return 'not-enabled';
  return 'failed';
}

/** How many times `prepareWsl` attempts `wsl --install ... --web-download` on transient network/HTTP errors. */
export const WSL_INSTALL_ATTEMPTS = 3;
/** Base backoff delay (ms) between transient WSL distribution download retries (`delay = base * attempt`). */
export const WSL_INSTALL_RETRY_DELAY_MS = 5_000;

/**
 * Whether a failed `wsl --install ... --web-download` output indicates a transient network or
 * upstream HTTP error (such as GitHub raw returning HTTP 503 `HTTP_E_STATUS_SERVICE_UNAVAIL`,
 * 502/504/500/429/408, or WinInet timeout/connection reset) that is safe to retry.
 */
export function isTransientWslInstallError(out: string): boolean {
  const text = wslText(out);
  return (
    /HTTP_E_STATUS_(?:SERVICE_UNAVAIL|BAD_GATEWAY|GATEWAY_TIMEOUT|SERVER_ERROR|REQUEST_TIMEOUT|TOO_MANY_REQUESTS)\b/i.test(text) ||
    /0x801901(?:98|ad|f4|f6|f7|f8)\b/i.test(text) ||
    /(?:WININET_E_|INET_E_|ERROR_INTERNET_)/i.test(text) ||
    /0x80072e(?:e2|e7|fd|fe|ff)\b/i.test(text) ||
    /\b(?:Service unavailable \(503\)|Bad Gateway \(502\)|Gateway Timeout \(504\)|Internal Server Error \(500\)|Too Many Requests \(429\)|Request Timeout \(408\))/i.test(
      text,
    ) ||
    /\b(?:connection reset|timed out|operation timed out)\b/i.test(text)
  );
}

/**
 * Single retry gate for `wsl --install ... --web-download` (mirrored by `bend/wsl_setup.bend`):
 * retries ONLY when attempts remain, the classified problem is a generic `failed` (never permanent
 * environment problems like `virtualization` or `not-enabled`), and the failure is transient.
 */
export function shouldRetryWslInstall(o: { attempt: number; maxAttempts?: number; problem: WslProblem; transient: boolean }): boolean {
  const maxAttempts = Math.max(1, o.maxAttempts ?? WSL_INSTALL_ATTEMPTS);
  return o.attempt < maxAttempts && o.problem === 'failed' && o.transient;
}

// --- Setting it up ------------------------------------------------------------------------------

/**
 * Run as root in the app's distribution, fixed text; what it works on in its environment. Refuses a
 * distribution that runs as WSL1 (exit 4: no user namespaces for the sandboxes). Once per
 * `PROVISION_VERSION` (kept in /etc/harness-relay-provisioned): a package setup a stopped run left
 * half done finished and broken packages mended first (keeping configuration files as they are, never
 * asking), then the sandboxes' packages, the Chromium shared libraries and fonts (so rootless Chrome
 * for Testing and Playwright's Chromium run out of the box), and what the server and the CLIs' installs
 * take (git, curl, bzip2, xz, unzip), and the app's user (the default one). At every start, whatever changed since: those
 * packages put back when one is gone, and wsl.conf written again when it is not the app's (that user;
 * no interop, so that nothing in the distribution starts a Windows program outside its sandbox; no
 * Windows PATH; no systemd, which the server does not need). Then Node.js's build for this processor,
 * when the one there is not `RELAY_NODE_VERSION`: downloaded (tried again), its checksum checked before
 * it is unpacked, its download removed whatever happens. Prints `provisioned` when it changed
 * something that needs the distribution restarted (wsl.conf, a new setup or Node.js), else `ready`.
 */
export const PROVISION_SCRIPT = [
  'set -eu',
  'case "$(uname -r)" in',
  '  *-microsoft-standard*|*WSL2*) ;;',
  '  *) echo "This distribution runs as WSL1" >&2; exit 4 ;;',
  'esac',
  'export DEBIAN_FRONTEND=noninteractive',
  'apt_get() { apt-get -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confold "$@"; }',
  `packages='ca-certificates curl git bzip2 xz-utils bubblewrap socat ripgrep slirp4netns iproute2 iptables util-linux ${WSL_BROWSER_PACKAGES.join(' ')}'`,
  'marker=/etc/harness-relay-provisioned',
  'changed=',
  'if [ "$(cat "$marker" 2>/dev/null)" != "$RELAY_PROVISION_VERSION" ]; then',
  '  dpkg --force-confold --configure -a || true',
  '  apt_get update -q',
  '  apt_get -f install -y -q',
  '  apt_get install -y -q --no-install-recommends $packages',
  '  id -u "$RELAY_WSL_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash "$RELAY_WSL_USER"',
  '  printf "%s\\n" "$RELAY_PROVISION_VERSION" > "$marker"',
  '  changed=1',
  'fi',
  'missing=',
  'for p in $packages; do',
  '  case "$(dpkg-query -W -f=\'${Status}\' "$p" 2>/dev/null || true)" in',
  '    *" installed") ;;',
  '    *) missing="$missing $p" ;;',
  '  esac',
  'done',
  'if [ -n "$missing" ]; then',
  '  apt_get update -q',
  '  apt_get install -y -q --no-install-recommends $missing',
  'fi',
  'printf \'[user]\\ndefault=%s\\n\\n[interop]\\nenabled=false\\nappendWindowsPath=false\\n\\n[boot]\\nsystemd=false\\n\' "$RELAY_WSL_USER" > /etc/wsl.conf.harness-relay',
  'if cmp -s /etc/wsl.conf.harness-relay /etc/wsl.conf; then',
  '  rm -f /etc/wsl.conf.harness-relay',
  'else',
  '  mv /etc/wsl.conf.harness-relay /etc/wsl.conf',
  '  changed=1',
  'fi',
  'if [ "$("$RELAY_NODE_DIR/bin/node" --version 2>/dev/null || true)" != "v$RELAY_NODE_VERSION" ]; then',
  '  case "$(uname -m)" in',
  '    x86_64) url=$RELAY_NODE_URL_X64; sum=$RELAY_NODE_SHA256_X64 ;;',
  '    aarch64) url=$RELAY_NODE_URL_ARM64; sum=$RELAY_NODE_SHA256_ARM64 ;;',
  '    *) echo "No Node.js build for $(uname -m)" >&2; exit 3 ;;',
  '  esac',
  '  tmp=$(mktemp -d)',
  '  trap \'rm -rf "$tmp" "$RELAY_NODE_DIR.new"\' EXIT',
  '  curl -fsSL --retry 3 --retry-delay 2 "$url" -o "$tmp/node.tar.gz"',
  '  echo "$sum  $tmp/node.tar.gz" | sha256sum -c - >/dev/null',
  '  rm -rf "$RELAY_NODE_DIR.new"',
  '  mkdir -p "$RELAY_NODE_DIR.new"',
  '  tar -xzf "$tmp/node.tar.gz" -C "$RELAY_NODE_DIR.new" --strip-components=1',
  '  rm -rf "$RELAY_NODE_DIR"',
  '  mv "$RELAY_NODE_DIR.new" "$RELAY_NODE_DIR"',
  '  changed=1',
  'fi',
  'if [ -f /etc/harness-relay-docker ]; then echo relay-docker=1; fi',
  'if [ -n "$changed" ]; then echo provisioned; else echo ready; fi',
].join('\n');

/**
 * Run as root in `HarnessRelay`, fixed text: ensures Docker Engine (`dockerd`) is running without
 * systemd (used on startup when `WSL_DOCKER_MARKER` exists, and after `INSTALL_DOCKER_SCRIPT`).
 * Never fights an already-working Docker socket (such as Docker Desktop's WSL integration). Switches
 * iptables to `iptables-legacy` when `nf_tables` NAT chains are unavailable on the WSL2 kernel,
 * verifies `/var/run/docker.pid` belongs to a live `dockerd` before skipping launch, starts
 * `dockerd` fully detached (letting it manage its own `containerd` and closing inherited stdio so
 * `wsl.exe` never hangs), and waits up to 20 s for `docker info` to answer. Prints `running`,
 * `not-installed`, or `started`.
 */
export const START_DOCKER_SCRIPT = [
  'set -eu',
  'if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then',
  '  echo running',
  '  exit 0',
  'fi',
  'if [ ! -x /usr/bin/dockerd ]; then',
  '  echo not-installed',
  '  exit 0',
  'fi',
  'if ! iptables -t nat -L >/dev/null 2>&1 && [ -x /usr/sbin/iptables-legacy ]; then',
  '  update-alternatives --set iptables /usr/sbin/iptables-legacy >/dev/null 2>&1 || true',
  '  if [ -x /usr/sbin/ip6tables-legacy ]; then',
  '    update-alternatives --set ip6tables /usr/sbin/ip6tables-legacy >/dev/null 2>&1 || true',
  '  fi',
  'fi',
  'alive=',
  'if [ -f /var/run/docker.pid ]; then',
  '  pid=$(cat /var/run/docker.pid 2>/dev/null || true)',
  '  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && [ "$(cat "/proc/$pid/comm" 2>/dev/null || true)" = "dockerd" ]; then',
  '    alive=1',
  '  else',
  '    rm -f /var/run/docker.pid',
  '  fi',
  'fi',
  'if [ -z "$alive" ]; then',
  '  setsid /usr/bin/dockerd </dev/null >/var/log/harness-relay-dockerd.log 2>&1 &',
  'fi',
  'i=0',
  'while [ "$i" -lt 40 ]; do',
  '  if docker info >/dev/null 2>&1; then',
  '    echo started',
  '    exit 0',
  '  fi',
  '  sleep 0.5',
  '  i=$((i + 1))',
  'done',
  'tail -n 30 /var/log/harness-relay-dockerd.log >&2 || true',
  'exit 1',
].join('\n');

/**
 * Run as root in `HarnessRelay`, fixed text: installs Ubuntu's `docker.io` package, adds
 * `$RELAY_WSL_USER` to the `docker` group, and writes `WSL_DOCKER_MARKER` so future starts launch
 * `dockerd` automatically. Detects Docker Desktop WSL integration bind-mounts (`/mnt/wsl/docker-desktop`
 * with symlinked `/usr/bin/docker`): when Docker Desktop is running, verifies `$RELAY_WSL_USER` can
 * reach it (`external:ready` vs `external:restart`); when Docker Desktop is stopped, fails with a clear
 * hint instead of letting `apt-get` collide with the bind-mounted `/usr/bin/docker`. Prints
 * `external:ready`, `external:restart`, `installed:restart` (when group membership changed), or
 * `installed:ready`.
 */
export const INSTALL_DOCKER_SCRIPT = [
  'set -eu',
  'case "$(uname -r)" in',
  '  *-microsoft-standard*|*WSL2*) ;;',
  '  *) echo "This distribution runs as WSL1" >&2; exit 4 ;;',
  'esac',
  'if [ ! -x /usr/bin/dockerd ] && [ -L /usr/bin/docker ] && [ -d /mnt/wsl/docker-desktop ]; then',
  '  if docker info >/dev/null 2>&1; then',
  '    if su -s /bin/sh "$RELAY_WSL_USER" -c "docker info >/dev/null 2>&1"; then',
  '      echo external:ready',
  '      exit 0',
  '    fi',
  '    if getent group docker >/dev/null 2>&1 && ! id -nG "$RELAY_WSL_USER" | tr " " "\\n" | grep -qx docker; then',
  '      usermod -aG docker "$RELAY_WSL_USER"',
  '    fi',
  '    echo external:restart',
  '    exit 0',
  '  fi',
  '  echo "Docker Desktop WSL integration is enabled for this distribution, but Docker Desktop is not running. Start Docker Desktop on Windows (or turn off its WSL integration for HarnessRelay to use built-in Docker Engine)." >&2',
  '  exit 1',
  'fi',
  'if [ ! -x /usr/bin/dockerd ] && command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then',
  '  if su -s /bin/sh "$RELAY_WSL_USER" -c "docker info >/dev/null 2>&1"; then',
  '    echo external:ready',
  '    exit 0',
  '  fi',
  '  if getent group docker >/dev/null 2>&1 && ! id -nG "$RELAY_WSL_USER" | tr " " "\\n" | grep -qx docker; then',
  '    usermod -aG docker "$RELAY_WSL_USER"',
  '  fi',
  '  echo external:restart',
  '  exit 0',
  'fi',
  'export DEBIAN_FRONTEND=noninteractive',
  'apt_get() { apt-get -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confold "$@"; }',
  'if [ ! -x /usr/bin/dockerd ] || ! command -v docker >/dev/null 2>&1; then',
  '  dpkg --force-confold --configure -a || true',
  '  apt_get update -q',
  '  apt_get -f install -y -q',
  '  apt_get install -y -q --no-install-recommends docker.io',
  'fi',
  'getent group docker >/dev/null 2>&1 || groupadd docker',
  'restart=',
  'if ! id -nG "$RELAY_WSL_USER" | tr " " "\\n" | grep -qx docker; then',
  '  usermod -aG docker "$RELAY_WSL_USER"',
  '  restart=1',
  'fi',
  'printf "1\\n" > /etc/harness-relay-docker',
  'if [ -n "$restart" ]; then echo installed:restart; else echo installed:ready; fi',
].join('\n');

/**
 * Run as root in the app's distribution, fixed text, after the server started (in the background):
 * its packages brought up to date once a week (`/var/lib/harness-relay/upgraded`'s time), as no
 * unattended upgrade runs there without systemd: git and curl among them, which Harness Relay's own
 * git and the installs use. An upgrade a stopped distribution cut short (the server killed, Windows
 * shutting down) is finished and its broken packages mended first (which may remove one that cannot
 * be mended), configuration files kept as they are without asking; the upgrade takes the new packages
 * an upgrade needs (`--with-new-pkgs`) and removes none. Prints `current` or `upgraded`.
 */
export const UPGRADE_SCRIPT = [
  'set -eu',
  'stamp=/var/lib/harness-relay/upgraded',
  'if [ -f "$stamp" ] && [ -n "$(find "$stamp" -mtime -7 2>/dev/null)" ]; then echo current; exit 0; fi',
  'export DEBIAN_FRONTEND=noninteractive',
  'apt_get() { apt-get -o DPkg::Lock::Timeout=120 -o Dpkg::Options::=--force-confold "$@"; }',
  'dpkg --force-confold --configure -a || true',
  'apt_get update -q',
  'apt_get -f install -y -q',
  'apt_get upgrade -y -q --with-new-pkgs',
  'mkdir -p /var/lib/harness-relay',
  'touch "$stamp"',
  'echo upgraded',
].join('\n');

export type WslServerCopyAction = 'reuse' | 'install' | 'fail-incomplete';

/**
 * Pure decision gate for `COPY_SCRIPT` (mirrored formally by `bend/wsl_setup.bend`'s
 * `wsl_server_copy_action`):
 * - Reuses an existing WSL2 copy ONLY when `.complete`, `server.mjs`, AND `web/index.html` all exist.
 * - Otherwise heals from the Windows source when valid (`install`), or fails closed (`fail-incomplete`)
 *   without marking an incomplete bundle `.complete`.
 */
export function wslServerCopyAction(o: {
  hasComplete: boolean;
  hasServerMjs: boolean;
  hasWebIndex: boolean;
  srcValid: boolean;
}): WslServerCopyAction {
  if (o.hasComplete && o.hasServerMjs && o.hasWebIndex) return 'reuse';
  return o.srcValid ? 'install' : 'fail-incomplete';
}

/**
 * Run as the app's user, fixed text: puts the app's server (`RELAY_SERVER_SRC`, on a Windows drive)
 * into the distribution's file system as `RELAY_SERVER_DEST`, unless it is there whole already
 * (`.complete`, `server.mjs`, and `web/index.html`), and removes the copies of other builds beside it.
 * Verifies both source and copied bundle contain `server.mjs` and `web/index.html` before marking
 * `.complete`. Prints the folder.
 */
export const COPY_SCRIPT = [
  'set -eu',
  'dest=$RELAY_SERVER_DEST',
  'if [ ! -f "$dest/.complete" ] || [ ! -f "$dest/server.mjs" ] || [ ! -f "$dest/web/index.html" ]; then',
  '  if [ ! -f "$RELAY_SERVER_SRC/server.mjs" ] || [ ! -f "$RELAY_SERVER_SRC/web/index.html" ]; then',
  '    echo "Incomplete server bundle at $RELAY_SERVER_SRC (missing server.mjs or web/index.html)" >&2',
  '    exit 2',
  '  fi',
  '  rm -rf "$dest.tmp"',
  '  mkdir -p "$dest.tmp"',
  '  cp -R "$RELAY_SERVER_SRC/." "$dest.tmp/"',
  '  if [ ! -f "$dest.tmp/server.mjs" ] || [ ! -f "$dest.tmp/web/index.html" ]; then',
  '    echo "Copied server bundle at $dest.tmp is missing server.mjs or web/index.html" >&2',
  '    rm -rf "$dest.tmp"',
  '    exit 2',
  '  fi',
  '  touch "$dest.tmp/.complete"',
  '  rm -rf "$dest"',
  '  mv "$dest.tmp" "$dest"',
  'fi',
  'for other in "$(dirname "$dest")"/*; do',
  '  if [ "$other" != "$dest" ]; then rm -rf "$other"; fi',
  'done',
  'printf "%s\\n" "$dest"',
].join('\n');

/**
 * A folder name for one build of the server: its version, its `server.mjs`, and (when present) its
 * built `web/index.html` (a build of the day keeps its version).
 */
export function serverKey(version: string, file: { size: number; mtimeMs: number }, webIndex?: { size: number; mtimeMs: number }): string {
  const hash = createHash('sha256').update(`${version}\0${file.size}\0${Math.round(file.mtimeMs)}`);
  if (webIndex) hash.update(`\0${webIndex.size}\0${Math.round(webIndex.mtimeMs)}`);
  return hash.digest('hex').slice(0, 16);
}

/**
 * The environment wsl.exe runs with, `vars` going into the distribution as they are (WSLENV's `/u`,
 * one way: from Windows), and nothing else of Windows' variables: none goes there unless named.
 * Strips case-insensitive collisions of `WSL_UTF8`, `WSLENV`, and every key in `vars` from `base`
 * so a differently-cased Windows variable (e.g. `WslEnv`, `wslenv`, `relay_web_dir`) can never
 * shadow our canonical uppercase entries in the Win32 environment block.
 */
export function wslEnv(base: NodeJS.ProcessEnv, vars: Record<string, string>): NodeJS.ProcessEnv {
  const managed = new Set<string>(['wsl_utf8', 'wslenv', ...Object.keys(vars).map((k) => k.toLowerCase())]);
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && !managed.has(k.toLowerCase())) env[k] = v;
  }
  env.WSL_UTF8 = '1';
  for (const [k, v] of Object.entries(vars)) env[k] = v;
  env.WSLENV = Object.keys(vars)
    .map((k) => `${k}/u`)
    .join(':');
  return env;
}

/** wsl.exe, in Windows' System32. */
export function wslExe(env: NodeJS.ProcessEnv): string {
  return win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'wsl.exe');
}

/** Whether a variable's value is a Windows path (a drive's, or a share's). */
const windowsPath = (v: string) => /^[A-Za-z]:[\\/]/.test(v) || v.startsWith('\\\\');

/**
 * How the server starts in the distribution, given the environment the app gives it on Windows
 * (`serverEnv`): wsl.exe's arguments (`env` for a PATH of the distribution's own and Node, then Node
 * and the server: no setting on the command line) and its environment. Its settings go through WSLENV:
 * the port, the host, and every RELAY_ variable, a Windows path in one as the distribution reads it
 * (left out when it cannot), but its own data and web folders in the distribution, its parent over
 * stdio, and no keyring (WSL has none) nor a key file of Windows'.
 */
export function wslServerLaunch(
  serverEnv: NodeJS.ProcessEnv,
  o: {
    windowsEnv: NodeJS.ProcessEnv;
    serverDir: string;
    dataDir?: string;
    distro?: string;
    /** Windows folders agents in WSL2 may not reach (the user's AppData, the app's own): RELAY_WINDOWS_PROTECTED. */
    protectedDirs?: readonly string[];
  },
): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const distro = o.distro ?? WSL_DISTRO;
  const vars: Record<string, string> = {};
  const skipped = new Set(['RELAY_KEYRING_SERVICE', 'RELAY_SECRETS_KEY_FILE', 'RELAY_PARENT', 'RELAY_WINDOWS_PROTECTED']);
  // Process lowercase/mixed-case keys first, then canonical uppercase keys so uppercase always wins on collision.
  const entries = Object.entries(serverEnv).sort(([a], [b]) => Number(a === a.toUpperCase()) - Number(b === b.toUpperCase()));
  for (const [k, v] of entries) {
    const upper = k.toUpperCase();
    if (v === undefined || !(upper.startsWith('RELAY_') || upper === 'PORT' || upper === 'HOST')) continue;
    if (skipped.has(upper)) continue;
    if (windowsPath(v)) {
      const inWsl = wslPathOf(v, distro);
      if (inWsl) vars[upper] = inWsl;
      else delete vars[upper];
    } else vars[upper] = v;
  }
  vars.RELAY_DATA_DIR = o.dataDir ?? WSL_DATA_DIR;
  vars.RELAY_WEB_DIR = posix.join(o.serverDir, 'web');
  vars.RELAY_PARENT = 'stdio';
  const kept = [...new Set((o.protectedDirs ?? []).map((d) => wslPathOf(d, distro)).filter((d): d is string => Boolean(d)))];
  if (kept.length) vars.RELAY_WINDOWS_PROTECTED = JSON.stringify(kept);
  // The user's own programs (pip's, uv's, a CLI installed by hand there) last, as a login shell's would be found.
  const path = [
    `${WSL_NODE_DIR}/bin`,
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
    `${WSL_HOME}/.local/bin`,
  ].join(':');
  return {
    file: wslExe(o.windowsEnv),
    args: [
      '-d',
      distro,
      '-u',
      WSL_USER,
      '--cd',
      WSL_HOME,
      '--exec',
      '/usr/bin/env',
      `PATH=${path}`,
      'LANG=C.UTF-8',
      `HOME=${WSL_HOME}`,
      `USER=${WSL_USER}`,
      `LOGNAME=${WSL_USER}`,
      'SHELL=/bin/bash',
      `${WSL_NODE_DIR}/bin/node`,
      posix.join(o.serverDir, 'server.mjs'),
    ],
    env: wslEnv(o.windowsEnv, vars),
  };
}

/**
 * Sorts what the server writes on its stdout in WSL into its messages to the app (each behind
 * `PARENT_LINE`, up to its newline) and its log (everything else, as it comes; a message cut between
 * two chunks waits for its end).
 */
export class ParentLines {
  private rest = '';

  push(chunk: string): { messages: unknown[]; log: string } {
    let text = this.rest + chunk;
    this.rest = '';
    const messages: unknown[] = [];
    let log = '';
    for (;;) {
      const at = text.indexOf(PARENT_LINE);
      if (at < 0) {
        log += text;
        break;
      }
      log += text.slice(0, at);
      const end = text.indexOf('\n', at);
      if (end < 0) {
        this.rest = text.slice(at);
        break;
      }
      const json = text.slice(at + PARENT_LINE.length, end);
      try {
        messages.push(JSON.parse(json));
      } catch {
        log += `${json}\n`;
      }
      text = text.slice(end + 1);
    }
    return { messages, log };
  }
}

/** How long the app waits for WSL's localhost forwarding to reach a port the server listens on in WSL2. */
export const FORWARD_TIMEOUT_MS = 60_000;

/**
 * Whether the server answers on 127.0.0.1:`port` from Windows: through WSL's localhost forwarding,
 * which reaches a port some time after it is listened on in WSL2 (a request at once is refused, as
 * the app's check found on GitHub's Windows runner). Asked until it answers as a server the app started
 * does (`/api/auth`: `desktop: true`), not another program that took the port on Windows meanwhile, or
 * for `timeoutMs`, or until `signal` ends the wait (the server exited).
 */
export async function forwarded(
  port: number,
  timeoutMs = FORWARD_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && !signal?.aborted) {
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/api/auth`, { signal: AbortSignal.timeout(2000) });
      const said = (await r.json().catch(() => undefined)) as { signedIn?: unknown; desktop?: unknown } | undefined;
      if (typeof said?.signedIn === 'boolean' && said.desktop === true) return true;
    } catch {
      // Not reached yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/**
 * The server in WSL as the supervisor sees it: wsl.exe, which the server's stdio go through. The
 * server's `listening` is handed on once Windows reaches its port (`reachable`), and what it says
 * meanwhile after it, in order: the supervisor opens the window as soon as it hears it.
 */
export function spawnWslServer(
  launch: { file: string; args: string[]; env: NodeJS.ProcessEnv },
  stopDistro: () => void,
  start: typeof spawn = spawn,
  reachable: (port: number, signal: AbortSignal) => Promise<boolean> = (port, signal) => forwarded(port, undefined, undefined, signal),
): ServerChild {
  const child = start(launch.file, launch.args, { env: launch.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  /** Ends a wait for Windows to reach the port once the server is gone: it never stops a later one. */
  const gone = new AbortController();
  child.on('exit', () => gone.abort());
  child.on('error', () => gone.abort());
  const lines = new ParentLines();
  // A character cut between two chunks (a Chinese title, a path) is decoded whole.
  const outText = new StringDecoder('utf8');
  const errText = new StringDecoder('utf8');
  const messageFns: ((m: unknown) => void)[] = [];
  const outputFns: ((chunk: string) => void)[] = [];
  /** Messages after `listening`, held until Windows reaches its port. */
  let held: unknown[] | undefined;
  const hand = (m: unknown) => {
    for (const fn of messageFns) fn(m);
  };
  const receive = (m: unknown) => {
    if (held) {
      held.push(m);
      return;
    }
    const listening = m as { type?: string; port?: unknown };
    if (listening?.type !== 'listening' || typeof listening.port !== 'number') return hand(m);
    held = [];
    const port = listening.port;
    void reachable(port, gone.signal).then((ok) => {
      if (gone.signal.aborted) return;
      if (!ok) {
        // A server the window cannot reach is no use: stopped, its start failing with this in its log.
        for (const fn of outputFns) fn(`[app] Windows does not reach port ${port} of WSL2 (is localhostForwarding off in .wslconfig?)\n`);
        child.kill();
        stopDistro();
        return;
      }
      const after = held ?? [];
      held = undefined;
      hand(m);
      // Defer held post-listening messages by one microtask so `Supervisor.run()` finishes
      // transitioning `state` to `'running'` before dispatching requests like `wsl-bridge`.
      if (after.length > 0) {
        queueMicrotask(() => {
          if (gone.signal.aborted) return;
          for (const next of after) hand(next);
        });
      }
    });
  };
  child.stdout?.on('data', (b: Buffer) => {
    const { messages, log } = lines.push(outText.write(b));
    if (log) for (const fn of outputFns) fn(log);
    for (const m of messages) receive(m);
  });
  child.stderr?.on('data', (b: Buffer) => {
    const text = errText.write(b);
    if (text) for (const fn of outputFns) fn(text);
  });
  child.stdin?.on('error', () => {});
  return {
    postMessage: (m: DesktopToServer) => {
      if (!child.stdin?.writable) return;
      // Drop ephemeral proactive frames under WSL2 stdio backpressure so interactive control traffic never stalls.
      if (m.type === 'proactive-frame' && child.stdin.writableNeedDrain) return;
      child.stdin.write(`${JSON.stringify(m)}\n`);
    },
    kill: () => {
      gone.abort();
      child.kill();
      // wsl.exe gone, the server could run on in the distribution: everything there stops.
      stopDistro();
    },
    onMessage: (fn) => void messageFns.push(fn),
    onExit: (fn) => {
      child.on('exit', (code) => fn(code ?? -1));
      child.on('error', (err) => {
        for (const out of outputFns) out(`[app] wsl.exe could not start: ${err.message}\n`);
        fn(-1);
      });
    },
    onOutput: (fn) => void outputFns.push(fn),
  };
}

/** What `prepareWsl` runs wsl.exe with (the app's `capture`; a fake one in the tests). */
export interface WslHost {
  run(
    args: string[],
    o: { vars?: Record<string, string>; timeoutMs: number },
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

export type WslPrepared = { ok: true; serverDir: string; installed: boolean } | { ok: false; problem: WslProblem; detail: string };

/**
 * Gets the app's distribution ready and its server in it: WSL checked (new enough), the distribution
 * installed when it is not there (`installing` is told first: it downloads Ubuntu), set up as root
 * (`PROVISION_SCRIPT`, restarted when it set something up), and the server copied in for this build.
 * Never asks for administrator rights: what needs them (installing WSL itself) is said instead.
 */
export async function prepareWsl(o: {
  host: WslHost;
  /** The app's server folder (resources\server), and its build's key (`serverKey`). */
  serverSrc: string;
  key: string;
  /** Where the distribution's disk goes, on Windows (%LOCALAPPDATA%\Harness Relay\wsl). */
  location: string;
  distro?: string;
  installing?: () => void;
  log?: (line: string) => void;
  installAttempts?: number;
  installRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<WslPrepared> {
  const distro = o.distro ?? WSL_DISTRO;
  const log = o.log ?? (() => {});
  const fail = (problem: WslProblem, r?: { stdout: string; stderr: string }, why = ''): WslPrepared => {
    const detail = `${why}${r ? wslText(`${r.stdout}\n${r.stderr}`).trim() : ''}`.trim();
    log(`[app] WSL2: ${problem}${detail ? `: ${detail}` : ''}`);
    return { ok: false, problem, detail };
  };
  const version = await o.host.run(['--version'], { timeoutMs: 30_000 });
  const v = version.code === 0 ? parseWslVersion(version.stdout) : undefined;
  if (!v) return fail('not-installed', version);
  if (!atLeast(v, WSL_MIN_VERSION)) return fail('old', undefined, `WSL ${v}`);
  const list = await o.host.run(['--list', '--quiet'], { timeoutMs: 30_000 });
  const present = list.code === 0 && parseDistros(list.stdout).some((d) => d.toLowerCase() === distro.toLowerCase());
  let installed = false;
  if (!present) {
    o.installing?.();
    const maxAttempts = Math.max(1, o.installAttempts ?? WSL_INSTALL_ATTEMPTS);
    const baseDelayMs = o.installRetryDelayMs ?? WSL_INSTALL_RETRY_DELAY_MS;
    const wait = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let attempt = 1; ; attempt++) {
      log(
        attempt === 1
          ? `[app] WSL2: installing ${WSL_IMAGE} as ${distro} in ${o.location}`
          : `[app] WSL2: retrying ${WSL_IMAGE} install as ${distro} (attempt ${attempt}/${maxAttempts})`,
      );
      const r = await o.host.run(
        ['--install', WSL_IMAGE, '--name', distro, '--location', o.location, '--version', '2', '--no-launch', '--web-download'],
        {
          timeoutMs: 30 * 60_000,
        },
      );
      if (r.code === 0) break;
      const combined = `${r.stdout}\n${r.stderr}`;
      const problem = wslProblem(combined);
      const transient = isTransientWslInstallError(combined);
      if (!shouldRetryWslInstall({ attempt, maxAttempts, problem, transient })) return fail(problem, r);
      const delayMs = baseDelayMs * attempt;
      const firstLine = wslText(combined).trim().split(/\r?\n/)[0] || 'transient error';
      log(`[app] WSL2: transient install error (${firstLine}); retrying in ${Math.round(delayMs / 1000)} s`);
      const partial = await o.host.run(['--list', '--quiet'], { timeoutMs: 30_000 });
      if (partial.code === 0 && parseDistros(partial.stdout).some((d) => d.toLowerCase() === distro.toLowerCase())) {
        await o.host.run(['--unregister', distro], { timeoutMs: 120_000 });
      }
      await wait(delayMs);
    }
    installed = true;
  }
  const provision = await o.host.run(['-d', distro, '-u', 'root', '--exec', '/bin/sh', '-c', PROVISION_SCRIPT], {
    vars: {
      RELAY_PROVISION_VERSION: PROVISION_VERSION,
      RELAY_WSL_USER: WSL_USER,
      RELAY_NODE_DIR: WSL_NODE_DIR,
      RELAY_NODE_VERSION: WSL_NODE.version,
      RELAY_NODE_URL_X64: wslNodeUrl('x64'),
      RELAY_NODE_SHA256_X64: WSL_NODE.sha256.x64,
      RELAY_NODE_URL_ARM64: wslNodeUrl('arm64'),
      RELAY_NODE_SHA256_ARM64: WSL_NODE.sha256.arm64,
    },
    timeoutMs: 30 * 60_000,
  });
  if (provision.code !== 0) {
    const said = `${provision.stdout}\n${provision.stderr}`;
    return fail(provision.code === 4 && /runs as WSL1/.test(said) ? 'wsl1' : wslProblem(said), provision);
  }
  if (/\bprovisioned\b/.test(provision.stdout)) {
    log(`[app] WSL2: ${distro} set up; restarting it`);
    await o.host.run(['--terminate', distro], { timeoutMs: 60_000 });
  }
  if (/^relay-docker=1$/m.test(wslText(provision.stdout))) {
    const docker = await ensureWslDocker({ host: o.host, distro, log });
    if (!docker.ok) log(`[app] WSL2: Docker did not start on boot (${docker.detail})`);
  }
  const src = wslPathOf(o.serverSrc, distro);
  if (!src) return fail('failed', undefined, `The app's server folder (${o.serverSrc}) is not on a drive WSL reaches. `);
  const dest = posix.join(WSL_ROOT, 'server', o.key);
  const copy = await o.host.run(['-d', distro, '-u', WSL_USER, '--exec', '/bin/sh', '-c', COPY_SCRIPT], {
    vars: { RELAY_SERVER_SRC: src, RELAY_SERVER_DEST: dest },
    timeoutMs: 10 * 60_000,
  });
  if (copy.code !== 0) return fail('failed', copy);
  return { ok: true, serverDir: dest, installed };
}

/**
 * Where the server runs: in WSL2 on Windows when the user chose it (`choice`, desktop.json) and, until
 * they choose, for a new install (no data of a server that ran on Windows: its conversations stay
 * where it ran, so an app that has some keeps running there until the user moves it); on Windows
 * itself otherwise, and on macOS and Linux always as it is.
 */
export function serverRuntime(o: {
  platform: NodeJS.Platform;
  choice?: 'wsl' | 'native';
  /** The server ran in WSL2 here before (`wslRan` in desktop.json): a start on Windows since, as when WSL2 could not start once, does not move it. */
  wslRan?: boolean;
  /** A new install's setups of WSL2 that failed in a row for a reason that may pass (`afterWslProblem`): tried again until `WSL_TRIES`. */
  wslFailed?: number;
  /** Data of a server that ran on Windows: the default folder's database, or a folder of the user's own (RELAY_DATA_DIR), which WSL2 would not use. */
  nativeData: boolean;
}): 'wsl' | 'native' {
  if (o.platform !== 'win32') return 'native';
  if (o.choice) return o.choice;
  if (o.wslRan) return 'wsl';
  // The data of the starts on Windows meanwhile does not keep a new install there.
  if (o.wslFailed && o.wslFailed < WSL_TRIES) return 'wsl';
  return o.nativeData ? 'native' : 'wsl';
}

/**
 * How many starts in a row a new install tries WSL2 when its setup failed for a reason that may pass
 * (`failed`: a download, a package mirror, a time limit) before it stays on Windows.
 */
export const WSL_TRIES = 3;

/**
 * Once WSL2 could not be set up and the server runs on Windows this time: what the app keeps
 * (`wslFailed`) and what it tells the user, by where the server is to run next.
 * - `restart`: still in WSL2 (the user chose it, or it ran there): Restart server in the menu tries again.
 * - `next-start`: a new install trying WSL2 by itself, a failure that may pass: tried again at the next
 *   start (`WSL_TRIES` in all), the conversations started meanwhile staying on Windows.
 * - `menu`: on Windows from now on (a problem the user has to fix first, or the tries used up): Run in
 *   WSL2 in the menu, once it is fixed.
 */
export function afterWslProblem(o: { problem: WslProblem; choice?: 'wsl' | 'native'; wslRan?: boolean; wslFailed?: number }): {
  wslFailed?: number;
  next: 'restart' | 'next-start' | 'menu';
} {
  if (o.choice === 'wsl' || o.wslRan) return { ...(o.wslFailed ? { wslFailed: o.wslFailed } : {}), next: 'restart' };
  if (o.problem !== 'failed') return { wslFailed: WSL_TRIES, next: 'menu' };
  const failed = (o.wslFailed ?? 0) + 1;
  return { wslFailed: failed, next: failed < WSL_TRIES ? 'next-start' : 'menu' };
}

/**
 * The Windows folders agents in WSL2 may not reach (RELAY_WINDOWS_PROTECTED, `windowsProtectedDirs` in
 * the server), as Windows paths, each once: the user's AppData, also where Windows was told to keep its
 * parts elsewhere (Roaming: Electron's `appData`; Local: LOCALAPPDATA), with the browsers' profiles,
 * other programs' sign-ins and the Startup folder; PowerShell's folders in Documents (`documents`,
 * also a Documents moved elsewhere, as to OneDrive), whose profiles run as PowerShell starts; and the
 * app's own: its install (whose server is copied in and run), its data and its distribution's disk.
 */
export function windowsProtectedFolders(o: {
  env: NodeJS.ProcessEnv;
  /** The user's folder, when USERPROFILE names none. */
  home: string;
  /** Electron's `appData` (Roaming) and `documents`, when it has them. */
  appData?: string;
  documents?: string;
  install: string;
  userData: string;
  disk: string;
}): string[] {
  const home = o.env.USERPROFILE?.trim() || o.home;
  const documents = [win32.join(home, 'Documents'), ...(o.documents ? [o.documents] : [])];
  const local = o.env.LOCALAPPDATA?.trim();
  return [
    ...new Set([
      win32.join(home, 'AppData'),
      ...(o.appData ? [o.appData] : []),
      ...(local ? [local] : []),
      ...documents.flatMap((d) => [win32.join(d, 'PowerShell'), win32.join(d, 'WindowsPowerShell')]),
      o.install,
      o.userData,
      o.disk,
    ]),
  ];
}

/**
 * The folders Windows' dialog gave, as the server in WSL2 reads them, and whether one could not be (a
 * share of another computer or another distribution, which the app then says).
 */
export function pickedForServer(paths: readonly string[], distro = WSL_DISTRO): { folders: string[]; unreachable: boolean } {
  const folders = paths.map((p) => wslPathOf(p, distro)).filter((p): p is string => Boolean(p));
  return { folders, unreachable: folders.length < paths.length };
}

/** Brings the distribution's packages up to date once a week (`UPGRADE_SCRIPT`), as root; what it said, for the log. */
export async function upgradeWsl(host: WslHost, distro = WSL_DISTRO): Promise<string> {
  const r = await host.run(['-d', distro, '-u', 'root', '--exec', '/bin/sh', '-c', UPGRADE_SCRIPT], { timeoutMs: 30 * 60_000 });
  const said = wslText(`${r.stdout}\n${r.stderr}`).trim();
  return r.code === 0 ? (said.split('\n').at(-1) ?? '') : `failed (${r.code}): ${said.slice(-600)}`;
}

/** Starts `dockerd` inside `distro` when installed and not already running (`START_DOCKER_SCRIPT`). */
export async function ensureWslDocker(o: {
  host: WslHost;
  distro?: string;
  log?: (line: string) => void;
}): Promise<{ ok: true; state: 'running' | 'started' | 'not-installed' } | { ok: false; detail: string }> {
  const distro = o.distro ?? WSL_DISTRO;
  const r = await o.host.run(['-d', distro, '-u', 'root', '--exec', '/bin/sh', '-c', START_DOCKER_SCRIPT], { timeoutMs: 60_000 });
  const out = wslText(r.stdout).trim();
  if (r.code !== 0) {
    const detail = wslText(`${r.stderr}\n${r.stdout}`).trim().slice(-800) || `exit code ${r.code ?? 'none'}`;
    return { ok: false, detail };
  }
  const last = out.split(/\r?\n/).at(-1)?.trim();
  const state = last === 'running' ? 'running' : last === 'not-installed' ? 'not-installed' : 'started';
  o.log?.(`[app] WSL2: Docker ${state}`);
  return { ok: true, state };
}

export type WslDockerSetupResult = { ok: true; needsRestart: boolean; source: 'external' | 'engine' } | { ok: false; detail: string };

/**
 * Single restart decision gate after setting up Docker Engine in `HarnessRelay` WSL2 (mirrored by
 * `bend/wsl_setup.bend`'s `wsl_docker_needs_restart`):
 * restarts the WSL server whenever `relay` was just added to `/etc/group`'s `docker` group OR the
 * currently running WSL server process does not yet carry the `docker` supplementary group (e.g.
 * retry after an earlier daemon start failure, or after a manual `usermod`).
 */
export function wslDockerNeedsRestart(o: { groupChanged: boolean; serverInDockerGroup: boolean }): boolean {
  return o.groupChanged || !o.serverInDockerGroup;
}

/**
 * Installs and starts Docker Engine inside `HarnessRelay` WSL2 (`INSTALL_DOCKER_SCRIPT` followed by
 * `START_DOCKER_SCRIPT`). Returns `needsRestart: true` when the running server needs to restart to
 * inherit `docker` group membership (`wslDockerNeedsRestart`).
 */
export async function setupWslDocker(o: {
  host: WslHost;
  distro?: string;
  /** Whether the currently running WSL server process already carries the `docker` supplementary group. */
  serverInDockerGroup?: boolean;
  log?: (line: string) => void;
}): Promise<WslDockerSetupResult> {
  const distro = o.distro ?? WSL_DISTRO;
  const log = o.log ?? (() => {});
  const serverInDockerGroup = o.serverInDockerGroup ?? false;
  log(`[app] WSL2: setting up Docker Engine in ${distro}`);
  const install = await o.host.run(['-d', distro, '-u', 'root', '--exec', '/bin/sh', '-c', INSTALL_DOCKER_SCRIPT], {
    vars: { RELAY_WSL_USER: WSL_USER },
    timeoutMs: 20 * 60_000,
  });
  if (install.code !== 0) {
    const detail = wslText(`${install.stderr}\n${install.stdout}`).trim().slice(-800) || `exit code ${install.code ?? 'none'}`;
    log(`[app] WSL2: Docker install failed: ${detail}`);
    return { ok: false, detail };
  }
  const out = wslText(install.stdout).trim();
  const last = out.split(/\r?\n/).at(-1)?.trim();
  if (last === 'external:ready' || last === 'external:restart') {
    const needsRestart = last === 'external:restart' || !serverInDockerGroup;
    log(
      `[app] WSL2: using existing Docker socket (Docker Desktop integration${needsRestart ? ', restarting server for group access' : ''})`,
    );
    return { ok: true, needsRestart, source: 'external' };
  }
  const started = await ensureWslDocker({ host: o.host, distro, log });
  if (!started.ok) {
    log(`[app] WSL2: Docker daemon failed to start: ${started.detail}`);
    return { ok: false, detail: started.detail };
  }
  return {
    ok: true,
    needsRestart: wslDockerNeedsRestart({ groupChanged: last === 'installed:restart', serverInDockerGroup }),
    source: 'engine',
  };
}

// --- Guided WSL2 install / update & auto-apply -------------------------------------------------

/** Plan for the guided WSL2 setup action offered for a given WSL problem (or when WSL is ready). */
export interface WslActionPlan {
  action: WslSetupAction;
  needsAdmin: boolean;
  needsReboot: boolean;
  /** Arguments passed to `wsl.exe`; empty for `switch` (prepareWsl handles distro setup directly). */
  wslArgs: readonly string[];
  /** Human-readable command shown for manual fallback. */
  command?: string;
}

/**
 * Decides what guided action Harness Relay can run to get WSL2 working for `problem`:
 * - `not-installed` / `not-enabled`: elevated `wsl --install --no-distribution` (requires reboot).
 * - `old`: elevated `wsl --update` (applies immediately without reboot).
 * - `wsl1`: non-elevated `wsl --set-version HarnessRelay 2` (applies immediately).
 * - `virtualization`: undefined (BIOS / nested virtualization cannot be enabled by software).
 * - `failed` / undefined (ready): `switch` (no elevation, runs `prepareWsl` and switches).
 * Mirrored formally in `bend/wsl_setup.bend` (`wsl_action_for`).
 */
export function wslActionFor(problem?: WslProblem, distro = WSL_DISTRO): WslActionPlan | undefined {
  switch (problem) {
    case 'virtualization':
      return undefined;
    case 'not-installed':
    case 'not-enabled':
      return {
        action: 'install',
        needsAdmin: true,
        needsReboot: true,
        wslArgs: ['--install', '--no-distribution'],
        command: 'wsl --install --no-distribution',
      };
    case 'old':
      return {
        action: 'update',
        needsAdmin: true,
        needsReboot: false,
        wslArgs: ['--update'],
        command: 'wsl --update',
      };
    case 'wsl1':
      return {
        action: 'upgrade-version',
        needsAdmin: false,
        needsReboot: false,
        wslArgs: ['--set-version', distro, '2'],
        command: `wsl --set-version ${distro} 2`,
      };
    case 'failed':
    case undefined:
      return {
        action: 'switch',
        needsAdmin: false,
        needsReboot: false,
        wslArgs: [],
      };
  }
}

/** Windows PowerShell executable, resolved under SystemRoot so PATH manipulation cannot hijack elevation. */
export function powershellExe(env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot?.trim() || env.SYSTEMROOT?.trim() || 'C:\\Windows';
  return win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Fixed PowerShell script that triggers Windows UAC (`-Verb RunAs`) to run `wsl.exe` with fixed
 * arguments passed solely through environment variables (never interpolated into script text).
 * Catches Win32 `ERROR_CANCELLED` (1223) explicitly so UAC dismissal returns exit code 1223 in
 * every Windows display language.
 */
export const ELEVATE_WSL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$argList = @()',
  'if ($env:RELAY_WSL_ARG0) { $argList += $env:RELAY_WSL_ARG0 }',
  'if ($env:RELAY_WSL_ARG1) { $argList += $env:RELAY_WSL_ARG1 }',
  'if ($env:RELAY_WSL_ARG2) { $argList += $env:RELAY_WSL_ARG2 }',
  'try { $p = Start-Process -FilePath $env:RELAY_WSL_EXE -ArgumentList $argList -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { if (($_.Exception -and $_.Exception.NativeErrorCode -eq 1223) -or ($_.Exception -and $_.Exception.InnerException -and $_.Exception.InnerException.NativeErrorCode -eq 1223)) { exit 1223 }; throw }',
].join('; ');

/** Builds the process launch specification for running a fixed `wsl.exe` command elevated via Windows UAC. */
export function elevatedWslLaunch(
  baseEnv: NodeJS.ProcessEnv,
  wslArgs: readonly string[],
): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  if (wslArgs.length === 0 || wslArgs.length > 3) {
    throw new Error(`Unexpected elevated WSL argument count: ${wslArgs.length}`);
  }
  const env: NodeJS.ProcessEnv = powershellTelemetryEnv({
    ...baseEnv,
    RELAY_WSL_EXE: wslExe(baseEnv),
    RELAY_WSL_ARG0: wslArgs[0] ?? '',
    RELAY_WSL_ARG1: wslArgs[1] ?? '',
    RELAY_WSL_ARG2: wslArgs[2] ?? '',
  });
  return {
    file: powershellExe(baseEnv),
    args: ['-NoProfile', '-NonInteractive', '-Command', ELEVATE_WSL_SCRIPT],
    env,
  };
}

/** Whether an elevated PowerShell / UAC invocation was dismissed by the user (ERROR_CANCELLED = 1223). */
export function isUacCancelled(code: number | null, output: string): boolean {
  if (code === 1223) return true;
  return /canceled by the user|cancelled by the user|The operation was canceled|1223/i.test(wslText(output));
}

/** Whether `wsl --install` returned a reboot-required status (3010 = ERROR_SUCCESS_REBOOT_REQUIRED). */
export function isRebootRequiredResult(code: number | null, output: string): boolean {
  if (code === 3010) return true;
  return /reboot|restart (?:your )?computer|重新開機|重新啟動(?:您的)?(?:電腦|系統)/i.test(wslText(output));
}

/** Approximate wall-clock timestamp (ms) when the operating system last booted. */
export function systemBootAt(nowMs = Date.now(), uptimeSec = uptime()): number {
  return Math.floor(nowMs - Math.max(0, uptimeSec) * 1000);
}

/**
 * Whether the operating system has rebooted since `wslRebootAt` (the epoch ms recorded when
 * `wsl --install` deferred switching until restart). A legacy `wslRebootPending` without
 * `wslRebootAt` is treated as already rebooted (`true`) so an upgraded install never loops forever
 * on a real post-reboot failure.
 */
export function hasRebootedSince(wslRebootAt: number | undefined, bootAtMs: number): boolean {
  if (wslRebootAt === undefined) return true;
  return bootAtMs >= wslRebootAt;
}

/** Outcome when `prepareWsl()` fails while `prefs.wslRebootPending` may be set. */
export type RebootFailureOutcome = 'keep-reboot-required' | 'clear-and-report';

/**
 * Decides whether a `prepareWsl()` failure means Windows is still waiting for its post-install
 * reboot (`keep-reboot-required`) or whether `wslRebootPending` must be cleared so the user sees
 * the real error (`clear-and-report`).
 *
 * - Without `rebootPending`, always reports the failure.
 * - Before Windows has actually rebooted (`!hasRebooted`), `not-installed`, `not-enabled`,
 *   `virtualization` (Hyper-V/VMP not active yet), or explicit reboot-required text stay in
 *   `reboot-required`.
 * - Once Windows HAS rebooted (`hasRebooted`), non-reboot failures (including `virtualization` when
 *   firmware/nested virtualization is off, or `not-installed`/`not-enabled`) ALWAYS clear
 *   `wslRebootPending` and report the real error, unless Windows itself explicitly reported a
 *   reboot-required message (`explicitRebootRequired`).
 *
 * Mirrored formally in `bend/wsl_setup.bend` (`wsl_reboot_failure_outcome`).
 */
export function rebootFailureOutcome(o: {
  rebootPending: boolean;
  hasRebooted: boolean;
  problem: WslProblem;
  explicitRebootRequired: boolean;
}): RebootFailureOutcome {
  if (!o.rebootPending) return 'clear-and-report';
  if (o.explicitRebootRequired) return 'keep-reboot-required';
  if (o.hasRebooted) return 'clear-and-report';
  if (o.problem === 'not-installed' || o.problem === 'not-enabled' || o.problem === 'virtualization') {
    return 'keep-reboot-required';
  }
  return 'clear-and-report';
}

/** Outcome of `migrationGate()`: whether native Windows data may be copied into WSL2. */
export type MigrationGateOutcome = 'allow' | 'skip-not-requested' | 'skip-no-source' | 'refuse-target-exists' | 'refuse-source-busy';

/**
 * Single safety gate for native Windows → WSL2 data migration:
 * - Never overwrites an existing WSL2 `relay.db` (`targetHasDb`).
 * - Never reads a live native Windows database while its server is still running (`nativeServerRunning`).
 * - Only runs when explicitly requested by the user and native `relay.db` exists.
 * Mirrored formally in `bend/wsl_setup.bend` (`wsl_migration_gate`).
 */
export function migrationGate(o: {
  requested: boolean;
  sourceHasDb: boolean;
  targetHasDb: boolean;
  nativeServerRunning: boolean;
}): MigrationGateOutcome {
  if (!o.requested) return 'skip-not-requested';
  if (!o.sourceHasDb) return 'skip-no-source';
  if (o.targetHasDb) return 'refuse-target-exists';
  if (o.nativeServerRunning) return 'refuse-source-busy';
  return 'allow';
}

/** Next persisted state after running a guided WSL setup command (`install`, `update`, `upgrade-version`, `switch`). */
export interface WslSetupTransition {
  /** Whether the user's persisted `runtime` should be updated to `'wsl'` (and `wslFailed` cleared). */
  setRuntimeWsl: boolean;
  /** Whether the app should wait for a Windows reboot before switching (auto-applies on next launch). */
  rebootPending: boolean;
  /** Whether native data migration should be queued for the upcoming switch. */
  migratePending: boolean;
  /** Whether the app should immediately restart the server into WSL2 right now. */
  switchNow: boolean;
}

/**
 * Pure state-machine transition after running a guided WSL command (or clicking Switch).
 * If the command failed or UAC was cancelled (`succeeded === false`), nothing is mutated and the app
 * never forces `runtime = 'wsl'` or sets pending flags.
 * Mirrored formally in `bend/wsl_setup.bend` (`wsl_post_install_transition`).
 */
export function afterWslSetupCommand(o: {
  action: WslSetupAction;
  succeeded: boolean;
  needsReboot: boolean;
  migrateRequested: boolean;
  sourceHasDb: boolean;
  targetHasDb: boolean;
}): WslSetupTransition {
  if (!o.succeeded) {
    return { setRuntimeWsl: false, rebootPending: false, migratePending: false, switchNow: false };
  }
  const canMigrate = o.migrateRequested && o.sourceHasDb && !o.targetHasDb;
  const reboot = o.action === 'install' && o.needsReboot;
  return {
    setRuntimeWsl: true,
    rebootPending: reboot,
    migratePending: canMigrate,
    switchNow: !reboot,
  };
}

/** Quick read-only probe of WSL availability and whether Harness Relay's WSL2 distro already has a `relay.db`. */
export async function probeWslStatus(
  host: WslHost,
  distro = WSL_DISTRO,
): Promise<{ problem?: WslProblem; distroPresent: boolean; hasWslData: boolean }> {
  const version = await host.run(['--version'], { timeoutMs: 15_000 });
  const v = version.code === 0 ? parseWslVersion(version.stdout) : undefined;
  if (!v) return { problem: 'not-installed', distroPresent: false, hasWslData: false };
  if (!atLeast(v, WSL_MIN_VERSION)) return { problem: 'old', distroPresent: false, hasWslData: false };
  const list = await host.run(['--list', '--quiet'], { timeoutMs: 15_000 });
  const distroPresent = list.code === 0 && parseDistros(list.stdout).some((d) => d.toLowerCase() === distro.toLowerCase());
  if (!distroPresent) return { distroPresent: false, hasWslData: false };
  const check = await host.run(
    ['-d', distro, '-u', WSL_USER, '--exec', '/bin/sh', '-c', 'if [ -f "$RELAY_DATA_FILE" ]; then echo yes; else echo no; fi'],
    {
      vars: { RELAY_DATA_FILE: posix.join(WSL_DATA_DIR, 'relay.db') },
      timeoutMs: 15_000,
    },
  );
  if (check.code !== 0) {
    const out = `${check.stdout}\n${check.stderr}`;
    return { problem: wslProblem(out), distroPresent: true, hasWslData: false };
  }
  return { distroPresent: true, hasWslData: wslText(check.stdout).trim() === 'yes' };
}

/**
 * Fixed shell script run as `WSL_USER` inside `HarnessRelay` to atomically place staged migrated data
 * (`RELAY_MIGRATE_SRC`, on a Windows drive) into `RELAY_MIGRATE_DEST` (`WSL_DATA_DIR`).
 * Refuses to overwrite if `$dest/relay.db` already exists (prints `exists` and exits 0).
 * Sets strict permissions (`700` on data dir, `600` on `relay.db` and `secrets.key`).
 */
export const MIGRATE_DATA_SCRIPT = [
  'set -eu',
  'src=$RELAY_MIGRATE_SRC',
  'dest=$RELAY_MIGRATE_DEST',
  'if [ -f "$dest/relay.db" ]; then echo exists; exit 0; fi',
  'parent=$(dirname "$dest")',
  'mkdir -p "$parent"',
  'stage="$dest.migrating"',
  'trap \'rm -rf "$stage"\' EXIT',
  'rm -rf "$stage"',
  'mkdir -p "$stage"',
  'chmod 700 "$stage"',
  'cp -R "$src/." "$stage/"',
  'if [ -f "$stage/relay.db" ]; then chmod 600 "$stage/relay.db"; fi',
  'if [ -f "$stage/secrets.key" ]; then chmod 600 "$stage/secrets.key"; fi',
  'if [ -d "$dest" ]; then',
  '  if [ -f "$dest/relay.db" ]; then rm -rf "$stage"; echo exists; exit 0; fi',
  '  rm -rf "$dest"',
  'fi',
  'mv "$stage" "$dest"',
  'chmod 700 "$dest"',
  'echo migrated',
].join('\n');

/** Where pre-update WSL2 DB snapshots and pre-rollback safety copies live inside `HarnessRelay`. */
export const WSL_ROLLBACK_DIR = `${WSL_DATA_DIR}/rollback`;

/**
 * Fixed Node.js one-liner run inside `HarnessRelay` WSL2 (`$WSL_NODE_DIR/bin/node -e`) to print
 * SQLite's `PRAGMA user_version` of `$RELAY_DB_FILE` (streaming any non-empty `-wal` one frame at a
 * time with full SQLite WAL header & cumulative frame checksum verification) without opening SQLite
 * or taking locks. Prints nothing when missing/invalid.
 */
export const WSL_READ_SCHEMA_NODE = [
  "const fs = require('node:fs');",
  'const f = process.env.RELAY_DB_FILE;',
  'if (!f || !fs.existsSync(f)) process.exit(0);',
  'const fd = fs.openSync(f, "r");',
  'const h = Buffer.alloc(100);',
  'const n = fs.readSync(fd, h, 0, 100, 0);',
  'fs.closeSync(fd);',
  'if (n < 100 || h.subarray(0, 16).toString("latin1") !== "SQLite format 3\\0") process.exit(0);',
  'let ver = h.readUInt32BE(60);',
  'const rawPs = h.readUInt16BE(16);',
  'const ps0 = rawPs === 1 ? 65536 : rawPs;',
  'const cksum = (b, st, ln, s0, s1, be) => {',
  '  let a = s0 >>> 0, c = s1 >>> 0;',
  '  for (let i = st; i < st + ln; i += 8) {',
  '    const x0 = be ? b.readUInt32BE(i) : b.readUInt32LE(i);',
  '    const x1 = be ? b.readUInt32BE(i + 4) : b.readUInt32LE(i + 4);',
  '    a = (a + x0 + c) >>> 0; c = (c + x1 + a) >>> 0;',
  '  }',
  '  return [a, c];',
  '};',
  'const wf = f + "-wal";',
  'let wfd;',
  'try {',
  '  const sz = fs.statSync(wf).size;',
  '  if (sz >= 156) {',
  '    wfd = fs.openSync(wf, "r");',
  '    const wh = Buffer.alloc(32);',
  '    if (fs.readSync(wfd, wh, 0, 32, 0) === 32) {',
  '      const m = wh.readUInt32BE(0);',
  '      if (m === 0x377f0682 || m === 0x377f0683) {',
  '        const be = m === 0x377f0683;',
  '        let [s0, s1] = cksum(wh, 0, 24, 0, 0, be);',
  '        if (s0 === wh.readUInt32BE(24) && s1 === wh.readUInt32BE(28)) {',
  '          const wp = wh.readUInt32BE(8);',
  '          const ps = wp >= 512 && wp <= 65536 ? wp : ps0;',
  '          if (ps >= 512 && (ps & (ps - 1)) === 0) {',
  '            const salt1 = wh.readUInt32BE(16), salt2 = wh.readUInt32BE(20), fsiz = 24 + ps;',
  '            const fb = Buffer.alloc(fsiz);',
  '            let pend;',
  '            for (let o = 32; o + fsiz <= sz; o += fsiz) {',
  '              if (fs.readSync(wfd, fb, 0, fsiz, o) < fsiz) break;',
  '              if (fb.readUInt32BE(8) !== salt1 || fb.readUInt32BE(12) !== salt2) break;',
  '              [s0, s1] = cksum(fb, 0, 8, s0, s1, be);',
  '              [s0, s1] = cksum(fb, 24, ps, s0, s1, be);',
  '              if (s0 !== fb.readUInt32BE(16) || s1 !== fb.readUInt32BE(20)) break;',
  '              if (fb.readUInt32BE(0) === 1 && fb.subarray(24, 40).toString("latin1") === "SQLite format 3\\0") pend = fb.readUInt32BE(84);',
  '              if (fb.readUInt32BE(4) > 0 && pend !== undefined) { ver = pend; pend = undefined; }',
  '            }',
  '          }',
  '        }',
  '      }',
  '    }',
  '  }',
  '} catch {} finally { if (wfd !== undefined) try { fs.closeSync(wfd); } catch {} }',
  'process.stdout.write(String(ver));',
].join('\n');

/**
 * Fixed shell script run as `WSL_USER` inside `HarnessRelay` to snapshot `$RELAY_DATA_DIR/relay.db`
 * into `$RELAY_DATA_DIR/rollback/pre-update.db` (mode `700`/`600`) after the WSL server has stopped.
 * Prints `none` when no DB exists, or `ok:<schemaVersion>` on success.
 */
export const WSL_SNAPSHOT_DB_SCRIPT = [
  'set -eu',
  'db="$RELAY_DATA_DIR/relay.db"',
  'if [ ! -f "$db" ]; then echo none; exit 0; fi',
  'ver=$(RELAY_DB_FILE="$db" "$RELAY_NODE_BIN" -e "$RELAY_SCHEMA_JS")',
  'if [ -z "$ver" ]; then echo none; exit 0; fi',
  'rdir="$RELAY_DATA_DIR/rollback"',
  'mkdir -p "$rdir"',
  'chmod 700 "$rdir"',
  'dest="$rdir/pre-update.db"',
  'cp "$db" "$dest.tmp"',
  'chmod 600 "$dest.tmp"',
  'mv "$dest.tmp" "$dest"',
  'if [ -s "$db-wal" ]; then',
  '  cp "$db-wal" "$dest-wal.tmp" && chmod 600 "$dest-wal.tmp" && mv "$dest-wal.tmp" "$dest-wal"',
  '  if [ -f "$db-shm" ]; then cp "$db-shm" "$dest-shm.tmp" && chmod 600 "$dest-shm.tmp" && mv "$dest-shm.tmp" "$dest-shm"; else rm -f "$dest-shm"; fi',
  'else',
  '  rm -f "$dest-wal" "$dest-shm"',
  'fi',
  'echo "ok:$ver"',
].join('\n');

/**
 * Fixed shell script run as `WSL_USER` inside `HarnessRelay` to restore the pinned
 * `$RELAY_DATA_DIR/rollback/pre-update.db` back to `relay.db` after saving a safety copy
 * `rollback/before-rollback-<ver>-<stamp>.db`. Prints `ok:<safetyBackupPath>` on success.
 */
export const WSL_RESTORE_DB_SCRIPT = [
  'set -eu',
  'db="$RELAY_DATA_DIR/relay.db"',
  'rdir="$RELAY_DATA_DIR/rollback"',
  'snap="$rdir/pre-update.db"',
  'if [ ! -f "$snap" ]; then echo "missing snapshot" >&2; exit 1; fi',
  'ver=$(RELAY_DB_FILE="$snap" "$RELAY_NODE_BIN" -e "$RELAY_SCHEMA_JS")',
  'if [ -z "$ver" ]; then echo "invalid snapshot" >&2; exit 1; fi',
  'mkdir -p "$rdir"',
  'chmod 700 "$rdir"',
  'safety=""',
  'if [ -f "$db" ]; then',
  '  safety="$rdir/before-rollback-$RELAY_SAFE_VER-$RELAY_STAMP.db"',
  '  cp "$db" "$safety.tmp" && chmod 600 "$safety.tmp" && mv "$safety.tmp" "$safety"',
  '  if [ -s "$db-wal" ]; then cp "$db-wal" "$safety-wal.tmp" && chmod 600 "$safety-wal.tmp" && mv "$safety-wal.tmp" "$safety-wal"; fi',
  'fi',
  'cp "$snap" "$db.restore-tmp"',
  'chmod 600 "$db.restore-tmp"',
  'mv "$db.restore-tmp" "$db"',
  'if [ -s "$snap-wal" ]; then',
  '  cp "$snap-wal" "$db-wal.restore-tmp" && chmod 600 "$db-wal.restore-tmp" && mv "$db-wal.restore-tmp" "$db-wal"',
  '  if [ -f "$snap-shm" ]; then cp "$snap-shm" "$db-shm.restore-tmp" && chmod 600 "$db-shm.restore-tmp" && mv "$db-shm.restore-tmp" "$db-shm"; else rm -f "$db-shm"; fi',
  'else',
  '  rm -f "$db-wal" "$db-shm"',
  'fi',
  'echo "ok:$safety"',
].join('\n');

/** Fixed shell script removing stale `pre-update.db*` inside WSL2 while keeping `before-rollback-*.db` safety copies. */
export const WSL_CLEANUP_ROLLBACK_DB_SCRIPT =
  'rm -f "$RELAY_DATA_DIR/rollback/pre-update.db" "$RELAY_DATA_DIR/rollback/pre-update.db-wal" "$RELAY_DATA_DIR/rollback/pre-update.db-shm"';

/** Snapshots `WSL_DATA_DIR/relay.db` inside `HarnessRelay` WSL2 after stopping the server. */
export async function snapshotWslDb(
  host: WslHost,
  o: { distro?: string; dataDir?: string } = {},
): Promise<{ file: string; schemaVersion: number } | undefined> {
  const distro = o.distro ?? WSL_DISTRO;
  const dataDir = o.dataDir ?? WSL_DATA_DIR;
  const res = await host.run(['-d', distro, '-u', WSL_USER, '--exec', '/bin/sh', '-c', WSL_SNAPSHOT_DB_SCRIPT], {
    vars: {
      RELAY_DATA_DIR: dataDir,
      RELAY_NODE_BIN: `${WSL_NODE_DIR}/bin/node`,
      RELAY_SCHEMA_JS: WSL_READ_SCHEMA_NODE,
    },
    timeoutMs: 60_000,
  });
  if (res.code !== 0) return undefined;
  const line = wslText(res.stdout).trim();
  const match = /^ok:(\d+)$/.exec(line);
  if (!match) return undefined;
  return { file: posix.join(dataDir, 'rollback', 'pre-update.db'), schemaVersion: Number(match[1]) };
}

/** Reads SQLite's `PRAGMA user_version` from `WSL_DATA_DIR/relay.db` inside `HarnessRelay` WSL2. */
export async function readWslDbSchemaVersion(host: WslHost, o: { distro?: string; dataDir?: string } = {}): Promise<number | undefined> {
  const distro = o.distro ?? WSL_DISTRO;
  const dataDir = o.dataDir ?? WSL_DATA_DIR;
  const res = await host.run(['-d', distro, '-u', WSL_USER, '--exec', `${WSL_NODE_DIR}/bin/node`, '-e', WSL_READ_SCHEMA_NODE], {
    vars: { RELAY_DB_FILE: posix.join(dataDir, 'relay.db') },
    timeoutMs: 20_000,
  });
  if (res.code !== 0) return undefined;
  const out = wslText(res.stdout).trim();
  return /^\d+$/.test(out) ? Number(out) : undefined;
}

/** Restores the pinned `rollback/pre-update.db` into `WSL_DATA_DIR/relay.db` inside `HarnessRelay` WSL2 (saving a safety backup first). */
export async function restoreWslDb(
  host: WslHost,
  o: { updatedToVersion: string; distro?: string; dataDir?: string; now?: number },
): Promise<{ safetyBackupPath?: string }> {
  const distro = o.distro ?? WSL_DISTRO;
  const dataDir = o.dataDir ?? WSL_DATA_DIR;
  const safeVer = o.updatedToVersion.replace(/[^A-Za-z0-9._-]/g, '_') || 'unknown';
  const stamp = String(Math.floor(o.now ?? Date.now()));
  const res = await host.run(['-d', distro, '-u', WSL_USER, '--exec', '/bin/sh', '-c', WSL_RESTORE_DB_SCRIPT], {
    vars: {
      RELAY_DATA_DIR: dataDir,
      RELAY_SAFE_VER: safeVer,
      RELAY_STAMP: stamp,
      RELAY_NODE_BIN: `${WSL_NODE_DIR}/bin/node`,
      RELAY_SCHEMA_JS: WSL_READ_SCHEMA_NODE,
    },
    timeoutMs: 60_000,
  });
  if (res.code !== 0) {
    throw new Error(wslText(res.stderr).trim() || `WSL database restore failed (exit code ${res.code})`);
  }
  const line = wslText(res.stdout).trim();
  const match = /^ok:(.*)$/.exec(line);
  const safety = match?.[1]?.trim();
  return safety ? { safetyBackupPath: safety } : {};
}

/** Removes stale `pre-update.db*` inside `HarnessRelay` WSL2 when no valid rollback record exists. */
export async function cleanupStaleWslRollbackSnapshot(host: WslHost, o: { distro?: string; dataDir?: string } = {}): Promise<void> {
  const distro = o.distro ?? WSL_DISTRO;
  const dataDir = o.dataDir ?? WSL_DATA_DIR;
  await host
    .run(['-d', distro, '-u', WSL_USER, '--exec', '/bin/sh', '-c', WSL_CLEANUP_ROLLBACK_DB_SCRIPT], {
      vars: { RELAY_DATA_DIR: dataDir },
      timeoutMs: 15_000,
    })
    .catch(() => undefined);
}
