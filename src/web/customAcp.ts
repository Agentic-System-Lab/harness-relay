// Pure logic for Settings → Members → Custom ACP harnesses (testable without a DOM):
// CLI argument parsing, compatibility report summarization, and one-click email report generation
// reusing src/web/report.ts's mailto/Gmail/clipboard length-fitting rules.

import { customAcpFingerprint, customAcpSlugFromName, validateCustomAcpInput } from '../shared/customAcp';
import type { AboutInfo, CustomAcpAuthMode, CustomAcpCheck, CustomAcpProbeReport } from '../shared/types';
import type { Messages } from './i18n';
import { GMAIL_MAX, MAILTO_MAX, REPORT_EMAIL, fitLink, gmailUrl, mailtoUrl, reportText, type MailLink } from './report';

export interface CustomAcpDraft {
  name: string;
  bin: string;
  argsText: string;
  authMode: CustomAcpAuthMode;
}

export const EMPTY_CUSTOM_ACP_DRAFT: CustomAcpDraft = {
  name: '',
  bin: '',
  argsText: 'acp',
  authMode: 'own',
};

/**
 * Splits an argument string into argv tokens, honoring single and double quotes while preserving
 * Windows file paths (such as `C:\Users\name\agent.mjs` or `"C:\My Folder\agent.mjs"`).
 * Inside double quotes, backslashes only escape a following `"` (or a backslash run immediately
 * preceding `"`, matching Windows `CommandLineToArgvW`); outside quotes, a backslash only escapes
 * whitespace or quotes. Never passes anything to a shell.
 */
export function parseArgsInput(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === '\\') {
        let count = 1;
        while (i + count < raw.length && raw[i + count] === '\\') count++;
        if (raw[i + count] === '"') {
          cur += '\\'.repeat(Math.floor(count / 2));
          if (count % 2 === 1) {
            cur += '"';
            i += count;
          } else {
            // Even number of backslashes before `"`: let the next loop iteration close the quote.
            i += count - 1;
          }
          continue;
        }
        cur += '\\'.repeat(count);
        i += count - 1;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      if (/\s/.test(next) || next === '"' || next === "'") {
        i++;
        cur += next;
        inToken = true;
        continue;
      }
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        out.push(cur);
        cur = '';
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (inToken) out.push(cur);
  return out;
}

/** Formats an argv array back into an editable string, quoting tokens that contain whitespace or quotes. */
export function formatArgsInput(args: readonly string[]): string {
  return args
    .map((a) => {
      if (!a) return '""';
      if (/[\s"']/.test(a)) {
        const escaped = a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
        return `"${escaped}"`;
      }
      return a;
    })
    .join(' ');
}

export function customAcpDraftFingerprint(d: Pick<CustomAcpDraft, 'bin' | 'argsText' | 'authMode'>): string {
  return customAcpFingerprint(d.bin, parseArgsInput(d.argsText), d.authMode);
}

export function customAcpDraftProblem(d: CustomAcpDraft, requireName: boolean): ReturnType<typeof validateCustomAcpInput> {
  return validateCustomAcpInput({
    name: d.name,
    bin: d.bin,
    args: parseArgsInput(d.argsText),
    requireName,
  });
}

export function customAcpPreviewSlug(name: string): string {
  return customAcpSlugFromName(name);
}

/** Splits a probe report's checks into blockers, warnings, and passed checks for clear display. */
export function groupCustomAcpChecks(checks: readonly CustomAcpCheck[]): {
  blockers: CustomAcpCheck[];
  warnings: CustomAcpCheck[];
  passed: CustomAcpCheck[];
} {
  return {
    blockers: checks.filter((c) => c.severity === 'blocker' && c.status === 'fail'),
    warnings: checks.filter((c) => c.severity === 'warning' && c.status === 'warn'),
    passed: checks.filter((c) => c.status === 'pass'),
  };
}

/**
 * Strips any home-directory paths from diagnostic text before including it in a one-click email report
 * so the user's username or local file paths are not accidentally shared.
 */
function scrubReportText(s: string): string {
  return s
    .replace(/\/Users\/[^/\s"'`]+/g, '/Users/<user>')
    .replace(/\/home\/[^/\s"'`]+/g, '/home/<user>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, 'C:\\Users\\<user>');
}

export interface CustomAcpEmailPayload {
  to: string;
  subject: string;
  body: string;
  fullText: string;
  mailto: MailLink;
  gmail: MailLink;
}

/**
 * Builds the one-click email report for a custom ACP compatibility check (especially when blocked,
 * or when reporting design/safety gaps). Never includes API keys, credentials, or user files.
 */
export function buildCustomAcpEmailReport(
  opts: {
    name: string;
    bin: string;
    args: readonly string[];
    authMode: CustomAcpAuthMode;
    report: CustomAcpProbeReport;
    about?: AboutInfo | null;
    lang: string;
  },
  t: Messages,
): CustomAcpEmailPayload {
  const m = t.settings.customAcp.email;
  const label = opts.name.trim() || opts.bin.trim() || 'custom-acp';
  const subject = m.subject(label, opts.report.verdict);
  const { blockers, warnings, passed } = groupCustomAcpChecks(opts.report.checks);
  const lines: string[] = [
    m.intro,
    '',
    `${m.harnessName}: ${label}`,
    `${m.command}: ${scrubReportText([opts.bin.trim(), ...opts.args].filter(Boolean).join(' '))}`,
    `${m.authMode}: ${opts.authMode}`,
    `${m.verdict}: ${opts.report.verdict}`,
  ];
  if (opts.report.capabilities.agentName || opts.report.capabilities.agentVersion) {
    lines.push(`${m.agentInfo}: ${[opts.report.capabilities.agentName, opts.report.capabilities.agentVersion].filter(Boolean).join(' ')}`);
  }
  if (blockers.length > 0) {
    lines.push('', `## ${m.blockersHeading} (${blockers.length})`);
    for (const b of blockers) {
      lines.push(`- [${b.id}] ${b.title}`);
      if (b.reason) lines.push(`  ${m.reason}: ${scrubReportText(b.reason)}`);
      if (b.suggestion) lines.push(`  ${m.suggestion}: ${scrubReportText(b.suggestion)}`);
      if (b.detail) lines.push(`  ${m.detail}: ${scrubReportText(b.detail)}`);
    }
  }
  if (warnings.length > 0) {
    lines.push('', `## ${m.warningsHeading} (${warnings.length})`);
    for (const w of warnings) {
      lines.push(`- [${w.id}] ${w.title}`);
      if (w.reason) lines.push(`  ${m.reason}: ${scrubReportText(w.reason)}`);
      if (w.detail) lines.push(`  ${m.detail}: ${scrubReportText(w.detail)}`);
    }
  }
  if (passed.length > 0) {
    lines.push('', `${m.passedHeading}: ${passed.map((p) => p.id).join(', ')}`);
  }
  if (opts.report.diagnostics?.stderrTail) {
    lines.push('', `${m.stderr}: ${scrubReportText(opts.report.diagnostics.stderrTail).slice(0, 400)}`);
  }
  lines.push('', '---');
  if (opts.about) {
    lines.push(`Harness Relay: ${opts.about.version} · ${opts.about.desktop ? 'Desktop' : 'Web'}`);
    lines.push(`OS: ${opts.about.os}`);
    lines.push(`Node.js: ${opts.about.node}`);
  }
  lines.push(`Language: ${opts.lang}`);

  const body = lines.join('\n');
  const fullText = reportText(REPORT_EMAIL, subject, body, t);
  const mailto = fitLink((s, b) => mailtoUrl(REPORT_EMAIL, s, b), subject, body, t.report.mail.pasteHere, MAILTO_MAX);
  const gmail = fitLink((s, b) => gmailUrl(REPORT_EMAIL, s, b), subject, body, t.report.mail.pasteHere, GMAIL_MAX);
  return { to: REPORT_EMAIL, subject, body, fullText, mailto, gmail };
}
