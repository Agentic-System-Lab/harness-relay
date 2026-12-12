/**
 * The security watch (`.github/workflows/security-watch.yml`): every day, whether what Harness Relay ships
 * has a known security fix it does not have yet, kept as one GitHub issue for each thing to do (label
 * `security-watch`):
 *
 * - node: the Node.js releases it pins (the Windows app's server in WSL2, `WSL_NODE` in `desktop/src/wsl.ts`;
 *   the one Settings installs CLIs with when npm is missing, `NODE_VERSION` in `src/server/cliInstall.ts`;
 *   the published Docker image's own, read from the image) against nodejs.org's releases: a newer security
 *   release of the same line, or a line past its end of life (nodejs/Release's schedule).
 * - electron: the desktop app's Electron (`desktop/package-lock.json`) still among the three newest stable
 *   majors, the ones Electron supports. Its newer versions come as Dependabot's pull requests
 *   (`.github/dependabot.yml`).
 * - image: the published Docker images (`agenticsystemlab/harness-relay:latest` and `:offline`, linux/amd64)
 *   scanned with Trivy, pinned by its digest, straight from Docker Hub (nothing pulled, no Docker socket for
 *   it): the vulnerabilities of medium severity or more that have a fixed version, grouped by where they come
 *   from (the system's packages, Node.js's own npm, corepack and Yarn, Harness Relay's packages, voice input's
 *   files, Cua), since that says what fixes them. A report that names no operating system is no scan.
 *   With --sarif, each image's findings also as SARIF (Trivy's own, converted from the same report), which
 *   the workflow uploads to GitHub's code scanning, one category per image: there they are alerts beside the
 *   repository's own, which a later upload without them closes. An image whose scan failed gets no file, so
 *   that its alerts stay as they were.
 *
 * An issue is opened once for each finding. It is updated when the finding changes, with a comment only
 * when there is something new to do (a newer security release, a new vulnerability), and closed once a run
 * no longer finds it, but only by a run that could check it: a source that could not be read changes none
 * of its issues. One closed by hand is not opened again for what it told of, only once that changes.
 *
 *   npx tsx scripts/security-watch.ts                     # say what it finds
 *   npx tsx scripts/security-watch.ts --issues            # and keep the issues (gh, with GH_TOKEN)
 *   npx tsx scripts/security-watch.ts --issues --dry-run  # read the issues, say what it would do
 *   npx tsx scripts/security-watch.ts --no-images         # leave out the images (no Docker needed)
 *   npx tsx scripts/security-watch.ts --sarif <folder>    # and write each image's findings there, <tag>.sarif
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WSL_NODE } from '../desktop/src/wsl';
import { NODE_VERSION } from '../src/server/cliInstall';
import { runGh, type Gh } from './cli-check/issues';
import { compareVersions, type Fetch } from './cli-check/versions';

export const ISSUE_LABEL = 'security-watch';

/** The published images it scans. */
export const IMAGES = ['agenticsystemlab/harness-relay:latest', 'agenticsystemlab/harness-relay:offline'] as const;

/** Trivy, the version this was tried with, by its multi-platform index's digest. */
export const TRIVY = 'ghcr.io/aquasecurity/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';

/** The severities it reports: low ones are left out. */
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM'] as const;

export const NODE_INDEX = 'https://nodejs.org/dist/index.json';
export const NODE_SCHEDULE = 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json';
export const ELECTRON_REGISTRY = 'https://registry.npmjs.org/electron';

/** What one issue is about. */
export interface Finding {
  /** What it is about, the same from one run to the next: the issue's key. */
  key: string;
  /** What it says now, short: when it changes, the issue is updated. */
  told: string;
  title: string;
  /** The issue's text, without its marker. */
  body: string;
  /** The vulnerabilities it lists, so that an update can say which are new. */
  ids?: string[];
  /** The comment an update posts when `told` changed, given the issue's body before. */
  comment?: (before: string) => string | undefined;
}

/** What one check found, and the keys it could tell about: only those are closed when not found. */
export interface Checked {
  findings: Finding[];
  /** Keys, or prefixes ending in `*`, whose state this run knows. */
  covers: string[];
  /** A line each, for the log. */
  lines: string[];
  errors: string[];
}

const empty = (): Checked => ({ findings: [], covers: [], lines: [], errors: [] });

function merge(...all: Checked[]): Checked {
  return {
    findings: all.flatMap((c) => c.findings),
    covers: all.flatMap((c) => c.covers),
    lines: all.flatMap((c) => c.lines),
    errors: all.flatMap((c) => c.errors),
  };
}

const major = (version: string) => Number(/^v?(\d+)\./.exec(version)?.[1] ?? NaN);
const bare = (version: string) => version.replace(/^v/, '');
const VERSION = /^\d+\.\d+\.\d+$/;

// ---------------------------------------------------------------------------
// Node.js

export interface NodeRelease {
  version: string;
  date: string;
  security: boolean;
}

/** A date as nodejs.org writes them (`2026-12-11`): nothing else of theirs goes into an issue, nor is compared. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** nodejs.org's releases, as `dist/index.json` lists them; what is not a release of numbers left out, a date not one. */
export function readNodeIndex(body: string): NodeRelease[] {
  const j = JSON.parse(body) as unknown;
  if (!Array.isArray(j)) throw new Error('not a list of releases');
  const out: NodeRelease[] = [];
  for (const r of j) {
    if (!r || typeof r !== 'object') continue;
    const e = r as Record<string, unknown>;
    if (typeof e.version !== 'string' || !VERSION.test(bare(e.version))) continue;
    out.push({
      version: bare(e.version),
      date: typeof e.date === 'string' && DATE.test(e.date) ? e.date : '',
      security: e.security === true,
    });
  }
  if (!out.length) throw new Error('no release in it');
  return out;
}

/** Each line's end of life (`v24` → `2028-04-30`), as nodejs/Release's schedule says; one not a date left out. */
export function readNodeSchedule(body: string): Record<string, string> {
  const j = JSON.parse(body) as unknown;
  if (!j || typeof j !== 'object') throw new Error('not a schedule');
  const out: Record<string, string> = {};
  for (const [line, v] of Object.entries(j as Record<string, unknown>))
    if (v && typeof v === 'object') {
      const end = (v as { end?: unknown }).end;
      if (typeof end === 'string' && DATE.test(end)) out[line] = end;
    }
  return out;
}

/** A Node.js release Harness Relay pins, and what to do to move it. */
export interface NodePin {
  /** In the issue's key. */
  id: string;
  /** What it is, in a title. */
  label: string;
  version: string;
  /** How to move it to another release. */
  howTo: string;
}

export const NODE_PINS: readonly NodePin[] = [
  {
    id: 'wsl',
    label: "the Windows app's server in WSL2",
    version: WSL_NODE.version,
    howTo:
      "Set `WSL_NODE` in `desktop/src/wsl.ts` to the new release, its two checksums from that release's `SHASUMS256.txt` once its signature by a Node.js releaser checks (nodejs/release-keys), with `docs/architecture.md` and `docs/architecture.zh-TW.md`; the app's next release sets its WSL2 distribution up again with it.",
  },
  {
    id: 'cli-installs',
    label: 'the Node.js Settings installs CLIs with',
    version: NODE_VERSION,
    howTo:
      "Set `NODE_VERSION` and `NODE_SHA256` in `src/server/cliInstall.ts` to the new release's, from its `SHASUMS256.txt` once its signature checks, and check that its npm still runs Claude Code's postinstall (the comment above them).",
  },
];

/** The image's Node.js, read from the published image: the pin it gets is the Node.js image's at its build. */
export const imagePin = (version: string): NodePin => ({
  id: 'image',
  label: 'the published Docker image',
  version,
  howTo:
    "The image copies Node.js from Node's own image of its line (`NODE_VERSION` in the `Dockerfile`) as it is built: publish a new release, whose Docker Hub workflow builds it again with the newest one.",
});

const releaseNote = (v: string) => `https://nodejs.org/en/blog/release/v${v}`;

/**
 * What a pin's line says: a newer security release of it than the pin (the issue tells of the newest
 * one), and its end of life when it came. `today` is a date as `2026-12-12`.
 */
export function nodeFindings(pin: NodePin, releases: readonly NodeRelease[], schedule: Record<string, string>, today: string): Checked {
  const out = empty();
  const m = major(pin.version);
  const line = releases.filter((r) => major(r.version) === m).sort((a, b) => compareVersions(b.version, a.version));
  // A pin nodejs.org does not list (a source that changed, or a pin mistyped) is not checked at all.
  if (!line.some((r) => r.version === pin.version)) {
    out.errors.push(`Node.js, ${pin.label}: ${pin.version} is not among nodejs.org's releases`);
    return out;
  }
  out.covers.push(`node:${pin.id}`);
  const newer = line.filter((r) => compareVersions(r.version, pin.version) > 0);
  const security = newer.filter((r) => r.security);
  const newest = line[0]?.version;
  out.lines.push(
    `Node.js, ${pin.label}: ${pin.version}; newest of ${m}.x ${newest ?? '?'}${security.length ? `, ${security.length} newer security release(s): ${security.map((r) => r.version).join(', ')}` : ', no newer security release'}`,
  );
  if (security.length) {
    const told = security[0]!.version;
    out.findings.push({
      key: `node:${pin.id}`,
      told,
      title: `Move ${pin.label} to Node.js ${newest} (it is on ${pin.version}, before security releases)`,
      body: [
        `${pin.label[0]!.toUpperCase()}${pin.label.slice(1)} runs Node.js ${pin.version}. Node.js has published security releases of its ${m}.x line since:`,
        '',
        ...security.map((r) => `- [${r.version}](${releaseNote(r.version)})${r.date ? ` (${r.date})` : ''}`),
        '',
        `The newest of the line is ${newest}. ${pin.howTo}`,
      ].join('\n'),
      comment: () => `Node.js ${told} is out, another security release (its notes: ${releaseNote(told)}).`,
    });
  }
  const end = schedule[`v${m}`];
  if (!end) {
    out.errors.push(`Node.js, ${pin.label}: nodejs/Release's schedule has no end of life for v${m}`);
    return out;
  }
  out.covers.push(`node-eol:${pin.id}`);
  if (end <= today)
    out.findings.push({
      key: `node-eol:${pin.id}`,
      told: String(m),
      title: `Move ${pin.label} off Node.js ${m}, past its end of life (${end})`,
      body: [
        `${pin.label[0]!.toUpperCase()}${pin.label.slice(1)} runs Node.js ${pin.version}, of the ${m}.x line, which Node.js stopped supporting on ${end} (https://github.com/nodejs/Release#release-schedule): it gets no more security releases.`,
        '',
        `Move it to a line Node.js still supports. ${pin.howTo}`,
      ].join('\n'),
    });
  return out;
}

// ---------------------------------------------------------------------------
// Electron

/** The newest stable Electron npm has (`dist-tags.latest`). */
export function readElectronLatest(body: string): string {
  const latest = (JSON.parse(body) as { 'dist-tags'?: { latest?: unknown } })['dist-tags']?.latest;
  if (typeof latest !== 'string' || !VERSION.test(latest)) throw new Error('no latest version');
  return latest;
}

/** The desktop app's Electron, as its lockfile installs it. */
export function lockedElectron(lockfile: string): string {
  const v = (JSON.parse(lockfile) as { packages?: Record<string, { version?: unknown }> }).packages?.['node_modules/electron']?.version;
  if (typeof v !== 'string' || !VERSION.test(v)) throw new Error('desktop/package-lock.json has no Electron');
  return v;
}

/** Electron supports its three newest stable majors (https://www.electronjs.org/docs/latest/tutorial/electron-timelines). */
export function electronFindings(locked: string, latest: string): Checked {
  const out = empty();
  out.covers.push('electron:support');
  const supported = major(latest) - 2;
  const ok = major(locked) >= supported;
  out.lines.push(
    `Electron: the desktop app's ${locked}; newest ${latest}, supported from ${supported} on: ${ok ? 'supported' : 'no longer supported'}`,
  );
  if (!ok)
    out.findings.push({
      key: 'electron:support',
      told: String(major(locked)),
      title: `Move the desktop app off Electron ${major(locked)}, which Electron no longer supports`,
      body: [
        `The desktop app runs Electron ${locked} (\`desktop/package-lock.json\`). Electron supports its three newest stable majors (https://www.electronjs.org/docs/latest/tutorial/electron-timelines), now ${supported} to ${major(latest)}: ${major(locked)} gets no more security fixes, Chromium's included.`,
        '',
        `Move \`desktop/package.json\`'s \`electron\` to a supported major (${latest} is the newest), with \`npm install --prefix desktop\`, then build, package and check the app on each system (\`npx tsx desktop/scripts/check-package.ts\`; CI packages it for Linux and Windows) before a release.`,
      ].join('\n'),
    });
  return out;
}

// ---------------------------------------------------------------------------
// The images

export interface Vulnerability {
  id: string;
  pkg: string;
  /** Where the package is, as Trivy names it (a path in the image, or the system's packages). */
  where: string;
  installed: string;
  fixed: string;
  severity: string;
  title: string;
  url: string;
}

/**
 * The registry's digest of the image Trivy scanned (its index, for a multi-platform image), from its report:
 * `<repository>@sha256:<hex>`, the repository the image's own. Undefined when the report names none.
 */
export function scannedDigest(body: string, image: string): string | undefined {
  const j = JSON.parse(body) as { Metadata?: { RepoDigests?: unknown } };
  const repo = image.replace(/:[^/:]+$/, '');
  const digests = Array.isArray(j.Metadata?.RepoDigests) ? (j.Metadata!.RepoDigests as unknown[]) : [];
  for (const d of digests) {
    const m = typeof d === 'string' ? /^(?:docker\.io\/)?([a-z0-9._/-]+)@(sha256:[0-9a-f]{64})$/.exec(d) : null;
    if (m && m[1] === repo) return `${repo}@${m[2]}`;
  }
  return undefined;
}

/** The vulnerabilities with a fixed version in Trivy's JSON report (schema 2) of the severities it reports. */
export function readTrivy(body: string): Vulnerability[] {
  const j = JSON.parse(body) as { SchemaVersion?: unknown; Metadata?: { OS?: { Family?: unknown } }; Results?: unknown };
  if (j.SchemaVersion !== 2) throw new Error(`Trivy's report has schema ${String(j.SchemaVersion)}, not 2`);
  // Trivy names the system it found and lists its packages' result even with nothing in it: without them it
  // read none of the system's packages, which is no scan, never a clean one.
  const results = Array.isArray(j.Results) ? (j.Results as { Class?: unknown }[]) : [];
  const family = j.Metadata?.OS?.Family;
  if (typeof family !== 'string' || !family || !results.some((r) => r?.Class === 'os-pkgs'))
    throw new Error("Trivy's report names no operating system: it did not read the system's packages");
  const out: Vulnerability[] = [];
  for (const r of results) {
    const res = r as { Target?: unknown; Class?: unknown; Vulnerabilities?: unknown };
    for (const v of Array.isArray(res.Vulnerabilities) ? res.Vulnerabilities : []) {
      const e = v as Record<string, unknown>;
      const str = (k: string) => (typeof e[k] === 'string' ? (e[k] as string) : '');
      if (!str('FixedVersion') || !(SEVERITIES as readonly string[]).includes(str('Severity'))) continue;
      out.push({
        id: str('VulnerabilityID'),
        pkg: str('PkgName'),
        where: res.Class === 'os-pkgs' ? 'os' : str('PkgPath') || String(res.Target ?? ''),
        installed: str('InstalledVersion'),
        fixed: str('FixedVersion'),
        severity: str('Severity'),
        title: str('Title'),
        url: str('PrimaryURL'),
      });
    }
  }
  return out;
}

/** The file an image's SARIF is written to: its tag's, `latest.sarif`. */
export const sarifFile = (image: string) => `${image.slice(image.lastIndexOf(':') + 1)}.sarif`;

/**
 * Trivy's SARIF of an image's report (`trivy convert --format sarif`), checked before it goes to code scanning,
 * where a result left out would close its alert: one run, of Trivy, of this image, with one result for each
 * vulnerability the report lists.
 */
export function checkSarif(sarif: string, report: string, image: string): void {
  const s = JSON.parse(sarif) as {
    version?: unknown;
    runs?: { tool?: { driver?: { name?: unknown } }; results?: unknown; properties?: { imageName?: unknown } }[];
  };
  const r = JSON.parse(report) as { Results?: { Vulnerabilities?: unknown }[] };
  const listed = (r.Results ?? []).reduce((n, x) => n + (Array.isArray(x?.Vulnerabilities) ? x.Vulnerabilities.length : 0), 0);
  const run = Array.isArray(s.runs) && s.runs.length === 1 ? s.runs[0] : undefined;
  if (s.version !== '2.1.0' || !run) throw new Error('not one run of SARIF 2.1.0');
  if (run.tool?.driver?.name !== 'Trivy') throw new Error(`a run of ${String(run.tool?.driver?.name)}, not Trivy`);
  if (run.properties?.imageName !== image) throw new Error(`of ${String(run.properties?.imageName)}, not ${image}`);
  const results = Array.isArray(run.results) ? run.results.length : -1;
  if (results !== listed) throw new Error(`${results} results for the report's ${listed} vulnerabilities`);
}

/** Where a vulnerable package comes from, which says what fixes it. */
export interface Origin {
  id: string;
  label: string;
  todo: string;
}

const ORIGINS: readonly (Origin & { test: (where: string) => boolean })[] = [
  {
    id: 'system',
    label: "the image's system packages (Wolfi)",
    todo: 'The image upgrades its system packages as it is built: a new release builds it again with their fixed versions, once Wolfi has them (the fixed versions above).',
    test: (w) => w === 'os',
  },
  {
    id: 'node',
    label: 'Node.js and its own npm, corepack and Yarn',
    todo: "These come with Node.js, copied from Node's own image as the image is built: a new release takes the newest Node.js of its line, which has them fixed once that Node.js, or the npm, corepack or Yarn it bundles, does. When no npm release has them yet, the issue stays open until one does (see npm's own issues, for example `npm/cli#10404` for tar 8); replacing what npm bundles breaks npm.",
    test: (w) => w === 'usr/local/bin/node' || /^usr\/local\/lib\/node_modules\/(npm|corepack)\//.test(w) || w.startsWith('opt/yarn-'),
  },
  {
    id: 'app',
    label: "Harness Relay's own packages",
    todo: 'Update the package (`npm update <name>`, or an `overrides` entry for one that comes through another), check with `npm test`, `npm run typecheck` and `npm run build`, and release.',
    test: (w) => w.startsWith('app/'),
  },
  {
    id: 'voice',
    label: "voice input's files (the offline image)",
    todo: 'Voice input installs these at the versions and checksums Settings pins (`src/server/voice.ts`): move to a fixed version there, which the next offline image installs.',
    test: (w) => w.startsWith('opt/relay-voice/'),
  },
  {
    id: 'cua',
    label: "Cua's program (the offline image)",
    todo: 'Cua is installed at `CUA_VERSION` (`src/server/computer/release.ts`): move to a Cua release that fixes it (the CLI versions workflow opens an issue for each new one).',
    test: (w) => w.startsWith('opt/relay-cua/'),
  },
];

const OTHER: Origin = {
  id: 'other',
  label: 'other files of the image',
  todo: 'Find what installs the package (its path above) and move it to a fixed version.',
};

export function originOf(where: string): Origin {
  const o = ORIGINS.find((x) => x.test(where));
  return o ? { id: o.id, label: o.label, todo: o.todo } : OTHER;
}

/** What one image's scan found, a list for each image. */
export type Scans = Record<string, Vulnerability[]>;

const SEVERITY_ORDER = (s: string) => (SEVERITIES as readonly string[]).indexOf(s);
const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
/**
 * Text put in a table cell, kept in it and shown as it was: its pipes escaped (a table splits its cells at a pipe
 * first, in a code span too), and its backslashes, so that one before a pipe shows (GitHub would take it for the
 * pipe's escape) and no Markdown that counts them ends the cell. In a code span a backslash then shows doubled.
 */
const inCell = (s: string) => s.replace(/[\\|]/g, '\\$&');
/** Text from Trivy in a table cell: one cell (one line), and no one mentioned. */
const cell = (s: string) => inCell(s.replace(/\s+/g, ' ').replace(/@/g, '@\u200b').trim());
/** At most `n` characters, counted as code points, so that no pair is cut in two. */
const clip = (s: string, n: number) => {
  const cps = [...s];
  return cps.length > n ? `${cps.slice(0, n).join('')}…` : s;
};
/** What Trivy's ids look like (CVE-…, GHSA-…), at a length one is. */
const ID = /^[A-Za-z0-9._:-]{1,60}$/;
/** Trivy's link for a vulnerability, unless it could end a table cell, mention someone or escape: Aqua's page then. */
const linkOf = (v: Vulnerability) =>
  /^https:\/\/[^\s()<>[\]|@\\`"']+$/.test(v.url) ? v.url : `https://avd.aquasec.com/nvd/${encodeURIComponent(v.id.toLowerCase())}`;
/** A vulnerability's id as the issue names it: a link to it, or, not one Trivy's ids look like, its text in one cell. */
const named = (id: string, link?: string) => (ID.test(id) ? (link ? `[${id}](${link})` : id) : cell(clip(id, 40)));
/** Text from Trivy in a code span: one line, no backtick, no one mentioned (none is, in a code span). */
const code = (s: string, n: number) => `\`${clip(s, n).replace(/\s+/g, ' ').replace(/`/g, "'")}\``;
/** The rows an issue lists at most. */
export const MAX_ROWS = 150;
/** The packages its first sentence names at most. */
export const MAX_PACKAGES = 20;
/** The new vulnerabilities an update's comment names at most. */
export const MAX_NEW = 100;
/** The longest body an issue gets, well within GitHub's 65,536 characters: rows past it are left out, as past `MAX_ROWS`. */
export const MAX_BODY = 60_000;
/** Whether `text` names this vulnerability, as a whole word (`CVE-2026-1` is not in `CVE-2026-12`). */
const names = (text: string, id: string) =>
  new RegExp(`(^|[^A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9-])`).test(text);

/** One finding for each origin with vulnerabilities in any image, each listed once with the images it is in. */
export function imageFindings(scans: Scans): Checked {
  const out = empty();
  out.covers.push('image:*');
  const byOrigin = new Map<string, { origin: Origin; rows: Map<string, Vulnerability & { images: string[] }> }>();
  for (const [image, vulns] of Object.entries(scans)) {
    const tag = image.split(':').pop()!;
    out.lines.push(
      `${image}: ${vulns.length} fixable vulnerabilit${vulns.length === 1 ? 'y' : 'ies'} (${SEVERITIES.map((s) => `${vulns.filter((v) => v.severity === s).length} ${s.toLowerCase()}`).join(', ')})`,
    );
    for (const v of vulns) {
      const origin = originOf(v.where);
      const group = byOrigin.get(origin.id) ?? { origin, rows: new Map() };
      byOrigin.set(origin.id, group);
      const id = `${v.id} ${v.pkg} ${v.installed} ${v.where}`;
      const row = group.rows.get(id) ?? { ...v, images: [] };
      if (!row.images.includes(tag)) row.images.push(tag);
      group.rows.set(id, row);
    }
  }
  for (const { origin, rows } of byOrigin.values()) {
    const list = [...rows.values()].sort(
      (a, b) =>
        SEVERITY_ORDER(a.severity) - SEVERITY_ORDER(b.severity) ||
        a.pkg.localeCompare(b.pkg) ||
        a.id.localeCompare(b.id) ||
        a.installed.localeCompare(b.installed) ||
        a.where.localeCompare(b.where),
    );
    const ids = [...new Set(list.map((v) => v.id))].sort();
    const pkgs = [...new Set(list.map((v) => `${v.pkg} ${v.installed}`))];
    const counts = SEVERITIES.map((s) => [s, list.filter((v) => v.severity === s).length] as const).filter(([, n]) => n);
    const head = [
      `Trivy (${TRIVY.split('@')[0]}) finds vulnerabilities with a fixed version in ${origin.label}, in the published images (${Object.keys(scans).join(', ')}, linux/amd64): ${pkgs
        .slice(0, MAX_PACKAGES)
        .map((p) => code(p, 120))
        .join(', ')}${pkgs.length > MAX_PACKAGES ? ` and ${pkgs.length - MAX_PACKAGES} more` : ''}.`,
      '',
      '| Vulnerability | Severity | Package | Installed | Fixed in | Images | Where |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    const lines = list.map(
      (v) =>
        `| ${named(v.id, linkOf(v))}${v.title ? ` ${cell(clip(v.title, 80))}` : ''} | ${v.severity.toLowerCase()} | ${cell(clip(v.pkg, 80))} | ${cell(clip(v.installed, 40))} | ${cell(clip(v.fixed, 80))} | ${v.images.join(', ')} | ${v.where === 'os' ? 'system' : inCell(code(v.where, 120))} |`,
    );
    // Every vulnerability named once more when some rows are left out, so that an update tells only of new ones:
    // as many as fit, when even no row leaves room for them all.
    const all = (k: number) =>
      `<details><summary>All ${ids.length} vulnerabilities</summary>\n\n${ids
        .slice(0, k)
        .map((id) => named(id))
        .join(', ')}${k < ids.length ? `, … (${ids.length - k} more)` : ''}\n\n</details>`;
    const tail = ['', origin.todo];
    const size = (lines: readonly string[]) => lines.reduce((n, l) => n + l.length + 1, 0);
    let shown = Math.min(lines.length, MAX_ROWS);
    let listed = ids.length;
    const more = (n: number) =>
      n < lines.length ? ['', `…and ${lines.length - n} more: \`npx tsx scripts/security-watch.ts\` lists them all.`, '', all(listed)] : [];
    const fits = () => size([...head, ...lines.slice(0, shown), ...more(shown), ...tail]) <= MAX_BODY;
    while (shown > 0 && !fits()) shown--;
    while (listed > 0 && !fits()) listed = Math.floor(listed * 0.9);
    out.findings.push({
      key: `image:${origin.id}`,
      // What it tells of whatever their severities (a vulnerability scored again tells nothing new).
      told: short([...new Set(list.map((v) => `${v.id} ${v.pkg} ${v.installed}`))].sort().join('\n')),
      ids,
      title: `Docker image: fixable vulnerabilities in ${origin.label} (${counts.map(([s, n]) => `${n} ${s.toLowerCase()}`).join(', ')})`,
      body: [...head, ...lines.slice(0, shown), ...more(shown), ...tail].join('\n'),
      comment: (before) => {
        const added = ids.filter((id) => !names(before, named(id)));
        if (!added.length) return undefined;
        const listed = added.slice(0, MAX_NEW).map((id) => named(id));
        return `New: ${listed.join(', ')}${added.length > MAX_NEW ? ` and ${added.length - MAX_NEW} more` : ''}.`;
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The issues

/** What marks an issue as the watch's, with its key and what it told of. */
export const marker = (f: Pick<Finding, 'key' | 'told'>) => `<!-- security-watch key=${f.key} told=${f.told} -->`;

export function parseMarker(body: string): { key: string; told: string } | undefined {
  const all = [...body.matchAll(/<!-- security-watch key=([a-z0-9:-]+) told=([A-Za-z0-9.]+) -->/g)];
  const m = all[all.length - 1];
  return m ? { key: m[1]!, told: m[2]! } : undefined;
}

/**
 * What an issue the watch closed itself tells of (the finding gone, or kept in another), in place of what it
 * told: so that only one closed by hand keeps the same finding from being opened again.
 */
export const GONE = 'gone';

export interface WatchIssue {
  number: number;
  title: string;
  body: string;
  /** `OPEN` or `CLOSED`, as `gh issue list --state all` says. */
  state: string;
}

export type WatchAction =
  | { kind: 'create'; title: string; body: string }
  | { kind: 'update'; number: number; title: string; body: string; comment?: string }
  | { kind: 'close'; number: number; comment: string; body: string };

const covered = (covers: readonly string[], key: string) =>
  covers.some((c) => (c.endsWith('*') ? key.startsWith(c.slice(0, -1)) : c === key));

const FOOTER =
  'The security watch (`.github/workflows/security-watch.yml`, `scripts/security-watch.ts`) keeps this issue: it updates it when this changes and closes it once a run no longer finds it. Closed by hand, it is opened again only when this changes.';

export const issueBody = (f: Finding) => `${f.body}\n\n${FOOTER}\n\n${marker(f)}`;

/**
 * What to do with the issues: for each finding, its open issue updated (with a comment when what it told
 * of changed and the finding says something new), or one opened unless one closed by hand told of the same;
 * a second open one for a key closed; an open one whose finding is gone closed, only when this run covers
 * its key.
 */
export function planIssues(checked: Pick<Checked, 'findings' | 'covers'>, issues: readonly WatchIssue[]): WatchAction[] {
  const actions: WatchAction[] = [];
  const marked = issues
    .map((issue) => ({ issue, m: parseMarker(issue.body) }))
    .filter((x): x is { issue: WatchIssue; m: { key: string; told: string } } => x.m !== undefined)
    .sort((a, b) => a.issue.number - b.issue.number);
  const isOpen = (i: WatchIssue) => i.state.toUpperCase() === 'OPEN';
  const keys = new Set(checked.findings.map((f) => f.key));
  for (const f of checked.findings) {
    const open = marked.filter((x) => x.m.key === f.key && isOpen(x.issue));
    const body = issueBody(f);
    const [first, ...extra] = open;
    if (first) {
      if (first.m.told !== f.told) {
        const comment = f.comment?.(first.issue.body);
        actions.push({ kind: 'update', number: first.issue.number, title: f.title, body, ...(comment ? { comment } : {}) });
      } else if (first.issue.title !== f.title || same(first.issue.body) !== same(body))
        actions.push({ kind: 'update', number: first.issue.number, title: f.title, body });
      for (const x of extra)
        actions.push({
          kind: 'close',
          number: x.issue.number,
          comment: `Kept in #${first.issue.number}.`,
          body: closedBody(x.issue.body, x.m.key),
        });
    } else if (!marked.some((x) => x.m.key === f.key && x.m.told === f.told && !isOpen(x.issue))) {
      actions.push({ kind: 'create', title: f.title, body });
    }
  }
  for (const { issue, m } of marked)
    if (isOpen(issue) && !keys.has(m.key) && covered(checked.covers, m.key))
      actions.push({
        kind: 'close',
        number: issue.number,
        comment: 'The security watch no longer finds this.',
        body: closedBody(issue.body, m.key),
      });
  return actions;
}

/** A body as GitHub may give it back: its line ends and the space around it set aside. */
const same = (body: string) => body.replace(/\r\n/g, '\n').trim();

/** An issue's body as the watch closes it: its marker (the last) telling of nothing. */
function closedBody(body: string, key: string): string {
  const at = body.lastIndexOf('<!-- security-watch key=');
  return `${body.slice(0, at).trimEnd()}\n\n${marker({ key, told: GONE })}`;
}

export function describeAction(a: WatchAction): string {
  if (a.kind === 'create') return `Opened an issue: ${a.title}`;
  if (a.kind === 'update') return `Updated #${a.number}${a.comment ? ', with a comment' : ''}: ${a.title}`;
  return `Closed #${a.number}`;
}

/**
 * Keeps the issues through gh, and says what it did, a line each; `dryRun` reads them and changes nothing.
 * The open ones and the newest closed ones are read apart, so that closed ones never crowd out an open one.
 * An action gh refuses does not stop the others: it is said, and fails the run.
 */
export async function keepIssues(checked: Checked, dryRun: boolean, gh: Gh): Promise<{ lines: string[]; errors: string[] }> {
  if (!dryRun)
    await gh([
      'label',
      'create',
      ISSUE_LABEL,
      '--color',
      'B60205',
      '--description',
      'A security fix that what Harness Relay ships does not have yet',
      '--force',
    ]);
  const list = async (state: string, limit: string) =>
    JSON.parse(
      await gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', state, '--json', 'number,title,body,state', '--limit', limit]),
    ) as WatchIssue[];
  const issues = [...(await list('open', '500')), ...(await list('closed', '200'))];
  const actions = planIssues(checked, issues);
  if (!actions.length) return { lines: ['Issues: nothing to change.'], errors: [] };
  if (dryRun) return { lines: actions.map((a) => `Would have: ${describeAction(a)}`), errors: [] };
  const lines: string[] = [];
  const errors: string[] = [];
  for (const a of actions) {
    try {
      if (a.kind === 'create') await gh(['issue', 'create', '--title', a.title, '--label', ISSUE_LABEL, '--body-file', '-'], a.body);
      else if (a.kind === 'update') {
        await gh(['issue', 'edit', String(a.number), '--title', a.title, '--body-file', '-'], a.body);
        if (a.comment) await gh(['issue', 'comment', String(a.number), '--body-file', '-'], a.comment);
      } else {
        await gh(['issue', 'edit', String(a.number), '--body-file', '-'], a.body);
        await gh(['issue', 'close', String(a.number), '--comment', a.comment]);
      }
      lines.push(describeAction(a));
    } catch (err) {
      errors.push(`${describeAction(a)}: ${(err as Error).message}`);
    }
  }
  return { lines, errors };
}

// ---------------------------------------------------------------------------
// The run

/** Runs a program with these arguments and gives its output; throws when it fails. */
export type Run = (bin: string, args: string[], timeoutMs: number) => Promise<string>;

const MAX_CAPTURE = 64 * 1024 * 1024;

export const runProgram: Run = async (bin, args, timeoutMs) => {
  const { runProcess } = await import('../src/server/process');
  const r = await runProcess({ bin, args, env: process.env, timeoutMs, maxCapture: MAX_CAPTURE });
  if (r.code !== 0)
    throw new Error(`${bin} ${args.slice(0, 2).join(' ')}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  if (r.stdoutTruncated) throw new Error(`${bin} ${args.slice(0, 2).join(' ')}: output past ${MAX_CAPTURE} bytes`);
  return r.stdout;
};

async function getText(fetchImpl: Fetch, url: string, accept?: string): Promise<string> {
  const res = await fetchImpl(url, {
    headers: { 'user-agent': 'harness-relay-security-watch', ...(accept ? { accept } : {}) },
    redirect: 'follow',
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

export interface WatchDeps {
  fetch: Fetch;
  run: Run;
  today: string;
  /** desktop/package-lock.json's text. */
  lockfile: string;
  images: boolean;
  /** The folder each image's SARIF is written to (`sarifFile()`), when asked for. */
  sarif?: string;
}

/**
 * Each image scanned by Trivy straight from the registry (`--image-src remote`: nothing pulled into Docker,
 * no Docker socket given to it), its database kept between the two in a volume of its own, which Docker
 * removes (a folder of the runner's would hold root's files it could not remove); with the registry's digest
 * of the first, whose Node.js `imageNode()` reads.
 */
async function scanImages(run: Run): Promise<{ scans: Scans; reports: Record<string, string>; digest?: string }> {
  const scans: Scans = {};
  const reports: Record<string, string> = {};
  let digest: string | undefined;
  const volume = `security-watch-trivy-${randomBytes(6).toString('hex')}`;
  await run('docker', ['volume', 'create', volume], 60_000);
  try {
    for (const image of IMAGES) {
      const report = await run(
        'docker',
        [
          'run',
          '--rm',
          '--volume',
          `${volume}:/root/.cache/trivy`,
          TRIVY,
          'image',
          '--image-src',
          'remote',
          '--platform',
          'linux/amd64',
          '--scanners',
          'vuln',
          '--ignore-unfixed',
          '--severity',
          SEVERITIES.join(','),
          '--format',
          'json',
          '--quiet',
          image,
        ],
        1_800_000,
      );
      scans[image] = readTrivy(report);
      reports[image] = report;
      if (image === IMAGES[0]) digest = scannedDigest(report, image);
    }
  } finally {
    await run('docker', ['volume', 'rm', '--force', volume], 60_000).catch(() => undefined);
  }
  return { scans, reports, ...(digest ? { digest } : {}) };
}

/**
 * Each image's report as Trivy's SARIF, written to `dir`, from a copy of the report in a folder of its own for
 * each image, never one written over (Docker's file sharing on macOS can keep a file's earlier size, and Trivy
 * then reads it cut short), which Trivy reads only, with no network (`convert` needs no database); each checked
 * (`checkSarif()`), one that cannot be made or checked an error of its own, its file left unwritten.
 */
async function writeSarif(run: Run, reports: Record<string, string>, dir: string): Promise<string[]> {
  const errors: string[] = [];
  for (const [image, report] of Object.entries(reports)) {
    const work = mkdtempSync(join(tmpdir(), 'security-watch-'));
    try {
      writeFileSync(join(work, 'report.json'), report);
      const sarif = await run(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--volume',
          `${work}:/in:ro`,
          TRIVY,
          'convert',
          '--format',
          'sarif',
          '--quiet',
          '/in/report.json',
        ],
        300_000,
      );
      checkSarif(sarif, report, image);
      writeFileSync(join(dir, sarifFile(image)), sarif);
    } catch (err) {
      errors.push(`The SARIF of ${image}: ${(err as Error).message}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  return errors;
}

/**
 * The Node.js of the image Trivy scanned: run by its digest, so that it is that image, pulled with no tag (none of
 * the computer's own is replaced or removed), and removed again.
 */
async function imageNode(run: Run, digest: string): Promise<string> {
  try {
    const out = await run('docker', ['run', '--rm', '--platform', 'linux/amd64', '--entrypoint', 'node', digest, '--version'], 1_800_000);
    return bare(out.trim());
  } finally {
    await run('docker', ['image', 'rm', digest], 120_000).catch(() => undefined);
  }
}

/** Every check, each on its own: one that cannot read its source says so and covers nothing. */
export async function watch(deps: WatchDeps): Promise<Checked> {
  const parts: Checked[] = [];
  let releases: NodeRelease[] | undefined;
  let schedule: Record<string, string> = {};
  try {
    releases = readNodeIndex(await getText(deps.fetch, NODE_INDEX));
    schedule = readNodeSchedule(await getText(deps.fetch, NODE_SCHEDULE));
    for (const pin of NODE_PINS) parts.push(nodeFindings(pin, releases, schedule, deps.today));
  } catch (err) {
    releases = undefined;
    parts.push({ ...empty(), errors: [`Node.js: ${(err as Error).message}`] });
  }
  try {
    parts.push(
      electronFindings(
        lockedElectron(deps.lockfile),
        readElectronLatest(await getText(deps.fetch, ELECTRON_REGISTRY, 'application/vnd.npm.install-v1+json')),
      ),
    );
  } catch (err) {
    parts.push({ ...empty(), errors: [`Electron: ${(err as Error).message}`] });
  }
  if (deps.images) {
    let digest: string | undefined;
    // Never a file of an earlier run's for an image this one could not scan.
    if (deps.sarif) {
      mkdirSync(deps.sarif, { recursive: true });
      for (const image of IMAGES) rmSync(join(deps.sarif, sarifFile(image)), { force: true });
    }
    try {
      const scanned = await scanImages(deps.run);
      parts.push(imageFindings(scanned.scans));
      digest = scanned.digest;
      if (deps.sarif) {
        const errors = await writeSarif(deps.run, scanned.reports, deps.sarif);
        if (errors.length) parts.push({ ...empty(), errors });
      }
      if (!digest) parts.push({ ...empty(), errors: [`The image's Node.js: Trivy's report names no digest of ${IMAGES[0]}`] });
    } catch (err) {
      parts.push({ ...empty(), errors: [`The images: ${(err as Error).message}`] });
    }
    // Apart from the scans: a Node.js it could not read leaves what they found as it is.
    if (digest) {
      try {
        const node = await imageNode(deps.run, digest);
        if (!VERSION.test(node)) throw new Error(`not a version: ${node}`);
        if (!releases) throw new Error("nodejs.org's releases not read");
        parts.push(nodeFindings(imagePin(node), releases, schedule, deps.today));
      } catch (err) {
        parts.push({ ...empty(), errors: [`The image's Node.js: ${(err as Error).message}`] });
      }
    }
  }
  return merge(...parts);
}

/** Today in Taiwan, as the releases count days. */
export const today = (now = new Date()) => new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);

export interface Args {
  issues: boolean;
  dryRun: boolean;
  images: boolean;
  sarif?: string;
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = { issues: false, dryRun: false, images: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--issues') args.issues = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-images') args.images = false;
    else if (a === '--sarif') {
      const dir = argv[++i];
      if (!dir || dir.startsWith('--')) throw new Error('--sarif needs a folder');
      args.sarif = dir;
    } else throw new Error(`Unknown option: ${a}`);
  }
  if (args.dryRun && !args.issues) throw new Error('--dry-run goes with --issues');
  if (args.sarif !== undefined && !args.images) throw new Error('--sarif goes with the images, not --no-images');
  return args;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const lockfile = readFileSync(new URL('../desktop/package-lock.json', import.meta.url), 'utf8');
  const checked = await watch({
    fetch,
    run: runProgram,
    today: today(),
    lockfile,
    images: args.images,
    ...(args.sarif ? { sarif: args.sarif } : {}),
  });
  for (const line of checked.lines) console.log(line);
  for (const f of checked.findings) console.log(`FOUND ${f.key}: ${f.title}`);
  for (const e of checked.errors) console.error(`could not check: ${e}`);
  if (!checked.findings.length && !checked.errors.length) console.log('Nothing found.');
  let failed = checked.errors.length > 0;
  if (args.issues) {
    const kept = await keepIssues(checked, args.dryRun, runGh);
    for (const line of kept.lines) console.log(line);
    for (const e of kept.errors) console.error(`could not keep an issue: ${e}`);
    failed ||= kept.errors.length > 0;
  }
  // A check that could not run, or an issue gh refused, fails the run, so that it is seen.
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error((err as Error).message);
      process.exit(1);
    },
  );
