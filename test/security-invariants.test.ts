import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (entry.isFile() && /\.(ts|tsx|mjs|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rel = (file: string) => relative(ROOT, file).split(sep).join('/');

describe('security & concurrency static invariants (prevention guardrails)', () => {
  const serverFiles = walkTs(join(ROOT, 'src', 'server'));
  const agentFiles = walkTs(join(ROOT, 'src', 'server', 'agents'));

  it('forbids creating temp dirs or running CLIs with cwd in shared os.tmpdir() (SEC-101, SEC-102, SEC-110)', () => {
    // Allowlisted sites:
    // - src/server/protect.ts: defines relayTmpDir() and fallback helpers
    // - src/server/agents/openhands.ts: unsandboxed full-access Unix socket path-length fallback (`hr-oh-`)
    const allow = new Set(['src/server/protect.ts', 'src/server/agents/openhands.ts']);
    const bad: string[] = [];
    const patterns = [
      /\bmkdtemp(?:Sync)?\s*\(\s*join\s*\(\s*tmpdir\s*\(\s*\)/,
      /\bmkdtemp(?:Sync)?\s*\(\s*path\.join\s*\(\s*os\.tmpdir\s*\(\s*\)/,
      /\bcwd:\s*(?:[A-Za-z_$][\w$.]*\s*\?\?\s*)?tmpdir\s*\(\s*\)/,
    ];
    for (const file of serverFiles) {
      const r = rel(file);
      if (allow.has(r)) continue;
      const src = readFileSync(file, 'utf8');
      for (const re of patterns) {
        if (re.test(src)) bad.push(`${r} matched ${re}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('forbids resolving agent-writable config paths via existsSync ? realpathSync : path before writes (SEC-104)', () => {
    const bad: string[] = [];
    const re = /existsSync\s*\([^)]+\)\s*\?\s*realpathSync\s*\([^)]+\)\s*:/;
    for (const file of agentFiles) {
      const src = readFileSync(file, 'utf8');
      if (re.test(src)) bad.push(rel(file));
    }
    expect(bad).toEqual([]);
  });

  it('forbids spreading raw earlier AcpToolCall directly inside acpCallInfo describe callbacks (SEC-103)', () => {
    const bad: string[] = [];
    const re = /acpCallInfo\s*\([^,]+,\s*(?:[^)]*\?\s*)?\(\)\s*=>\s*\(\{\s*\.\.\.\w+/;
    for (const file of agentFiles) {
      const src = readFileSync(file, 'utf8');
      if (re.test(src)) bad.push(rel(file));
    }
    expect(bad).toEqual([]);
  });

  it('forbids bare rel.startsWith("..") containment checks in src/server (SEC-108)', () => {
    const bad: string[] = [];
    const re = /\b\w+\.startsWith\(\s*['"]\.\.['"]\s*\)/;
    for (const file of serverFiles) {
      const src = readFileSync(file, 'utf8');
      if (re.test(src)) bad.push(rel(file));
    }
    expect(bad).toEqual([]);
  });

  it('forbids bare openSync(file, "r") in src/server/agents without O_NOFOLLOW | O_NONBLOCK (SEC-107)', () => {
    const bad: string[] = [];
    const re = /\bopenSync\s*\([^,]+,\s*['"]r['"]\s*\)/;
    for (const file of agentFiles) {
      const src = readFileSync(file, 'utf8');
      if (re.test(src)) bad.push(rel(file));
    }
    expect(bad).toEqual([]);
  });

  it('forbids fetch(..., { redirect: "follow" }) in runtime installers (SEC-106)', () => {
    const targets = ['src/server/decisionSetup.ts', 'src/server/cliInstall.ts', 'src/server/ollama.ts'];
    const bad: string[] = [];
    const re = /redirect\s*:\s*['"]follow['"]/;
    for (const r of targets) {
      const src = readFileSync(join(ROOT, r), 'utf8');
      if (re.test(src)) bad.push(r);
    }
    expect(bad).toEqual([]);
  });

  it('forbids bare copyFile() in src/server/attachments.ts (SEC-01)', () => {
    const src = readFileSync(join(ROOT, 'src', 'server', 'attachments.ts'), 'utf8');
    expect(src).not.toMatch(/\bcopyFile\s*\(/);
  });

  it('forbids predictable PID write-probe redirections in docker/*.sh (SEC-111)', () => {
    const dockerDir = join(ROOT, 'docker');
    if (!existsSync(dockerDir)) return;
    const bad: string[] = [];
    const re = /:\s*>"\$[A-Za-z0-9_]*probe|\.relay-write-check\.\$\$/;
    for (const entry of readdirSync(dockerDir)) {
      if (!entry.endsWith('.sh')) continue;
      const src = readFileSync(join(dockerDir, entry), 'utf8');
      if (re.test(src)) bad.push(`docker/${entry}`);
    }
    expect(bad).toEqual([]);
  });

  it('drains and kills child processes BEFORE closing the HTTP listen socket in shutdown() (SEC-105)', () => {
    const src = readFileSync(join(ROOT, 'src', 'server', 'index.ts'), 'utf8');
    const start = src.indexOf('async function shutdown');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, start + 2500);
    const killIdx = body.indexOf('await killAll()');
    const closeIdx = body.indexOf('server.close(');
    expect(killIdx).toBeGreaterThan(-1);
    expect(closeIdx).toBeGreaterThan(killIdx);
    expect(src).toContain('isShuttingDown:');
  });

  it('enforces HTTPS-only TLS 1.2+ curl flags in cliInstall.ts (SEC-112)', () => {
    const src = readFileSync(join(ROOT, 'src', 'server', 'cliInstall.ts'), 'utf8');
    const curlArgs = [...src.matchAll(/args:\s*\['-fsSL'[^\]]+\]/g)].map((m) => m[0]);
    expect(curlArgs.length).toBeGreaterThanOrEqual(2);
    for (const call of curlArgs) {
      expect(call).toContain("'--proto'");
      expect(call).toContain("'=https'");
      expect(call).toContain("'--tlsv1.2'");
    }
  });

  it('runs expect-reply cycle detection in Store.sendOut() regardless of HELD_SENDING target state (M3 MC-2)', () => {
    const src = readFileSync(join(ROOT, 'src', 'server', 'store.ts'), 'utf8');
    const start = src.indexOf('private sendOut(');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, start + 2200);
    expect(body).not.toContain('hold === null && expectReply');
    expect(body).toContain('openReplyWaitGraph(r.group_id, true)');
  });

  it('enforces host UI framing protection, desktop debug-flag guard, and Dependabot cooldown (SEC-06, SEC-14, SEC-112)', () => {
    const ports = readFileSync(join(ROOT, 'src', 'server', 'ports.ts'), 'utf8');
    const web = readFileSync(join(ROOT, 'src', 'server', 'web.ts'), 'utf8');
    const desktopMain = readFileSync(join(ROOT, 'desktop', 'src', 'main.ts'), 'utf8');
    const dependabot = readFileSync(join(ROOT, '.github', 'dependabot.yml'), 'utf8');
    expect(ports).toContain("frame-ancestors 'none'");
    expect(web).toContain('X-Frame-Options');
    expect(desktopMain).toContain('hasForbiddenDebugArg');
    expect(dependabot).toContain('cooldown:');
  });
});
