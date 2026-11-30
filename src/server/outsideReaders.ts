import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  ADDED,
  databaseTime,
  dirsBelow,
  entries,
  filesSince,
  headLines,
  mtimeOf,
  parse,
  readParts,
  readWhole,
  tailLines,
  timeOf,
  typed,
  withDatabase,
  type Candidate,
  type OutsideReader,
  type SessionRead,
} from './outsideHistory';

/*
 * How Harness Relay reads each coding-agent CLI's own sessions, for suggestions to explore
 * (`outsideHistory.ts` says what is read and how Harness Relay's own runs are left out): where each keeps
 * them, how to list those changed since a time, and how to take the prompts the user typed out of one. Each
 * format was read from the CLI's own files (and from AgentsView's parsers), at the versions named beside it.
 */

// --- Claude Code ---------------------------------------------------------------------------------------

/**
 * The prompts the user typed in a Claude Code session, with its folder: none (`own: false`) for a session
 * a program ran (an `sdk-*` entrypoint, such as Harness Relay's runs) or a subagent's.
 */
export function claudePrompts(lines: readonly string[], since = 0): SessionRead {
  let project: string | undefined;
  let id: string | undefined;
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.type !== 'user') continue;
    if (programRun(e)) return { own: false, prompts: [] };
    if (typeof e.cwd === 'string') project = e.cwd;
    if (typeof e.sessionId === 'string') id = e.sessionId;
    if (e.isMeta === true || e.isCompactSummary === true) continue;
    if (since && timeOf(e.timestamp) <= since) continue;
    prompts.push(...typed(e.message?.content, 'text'));
  }
  return { own: true, ...(id ? { id } : {}), ...(project ? { project } : {}), prompts };
}

/** A Claude Code record that says a program ran its session (`claude -p`, the SDK) or that it is a subagent's. */
const programRun = (e: Record<string, any>) =>
  (typeof e.entrypoint === 'string' && e.entrypoint.startsWith('sdk')) || e.isSidechain === true;

const claude: OutsideReader = {
  cli: 'claude',
  folders: (env, home) => [join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'), 'projects')],
  shared: true,
  marked: true,
  async list(root, since) {
    const files = await filesSince(await dirsBelow(root, 1), since, (n) => n.endsWith('.jsonl'));
    return files.map((f) => ({
      cli: 'claude' as const,
      at: f.at,
      async read(after) {
        // A program's session (Harness Relay's runs among them) says so from its first lines: not read further.
        const head = await readParts(f.path, true);
        if (!head) return { own: false, prompts: [] };
        if (
          headLines(head.head, head.whole).some(
            (l) => (l.includes('"sdk') || l.includes('"isSidechain":true')) && programRun(parse(l) ?? {}),
          )
        )
          return { own: false, prompts: [] };
        const parts = await readParts(f.path);
        if (!parts) return { own: false, prompts: [] };
        const read = claudePrompts(tailLines(parts.tail, parts.whole), after);
        // The file's name is the session's id.
        return { ...read, id: read.id ?? f.path.replace(/^.*[\\/]/, '').replace(/\.jsonl$/, '') };
      },
    }));
  },
};

// --- Codex -----------------------------------------------------------------------------------------------

/** The sources of the sessions the user typed in themselves: Codex's own UI and an editor's (the desktop app's too). */
const CODEX_TYPED_SOURCES = new Set(['cli', 'vscode']);

/**
 * The prompts the user typed in a Codex session, with its folder: none (`own: false`) for one Harness
 * Relay ran, one another program ran (`codex exec`, `codex mcp-server`, Codex's own internal runs), a
 * subagent's (a `source` that is not a string), or one whose first line (`head`'s) is not its `session_meta`.
 */
export function codexPrompts(head: string, lines: readonly string[], since = 0): SessionRead {
  const end = head.indexOf('\n');
  const meta = end < 0 ? undefined : parse(head.slice(0, end));
  const p = meta?.type === 'session_meta' ? meta.payload : undefined;
  if (!p || typeof p !== 'object') return { own: false, prompts: [] };
  if (p.originator === 'harness_relay') return { own: false, prompts: [] };
  if (p.source !== undefined && !(typeof p.source === 'string' && CODEX_TYPED_SOURCES.has(p.source))) return { own: false, prompts: [] };
  const project = typeof p.cwd === 'string' ? p.cwd : undefined;
  const id = typeof p.id === 'string' ? p.id : undefined;
  const events: string[] = [];
  const messages: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || (since && timeOf(e.timestamp) <= since)) continue;
    const q = e.payload;
    if (!q || typeof q !== 'object') continue;
    if (e.type === 'event_msg' && q.type === 'user_message' && typeof q.message === 'string') {
      const text = q.message.trim();
      if (text && !ADDED.test(text)) events.push(text);
    } else if (e.type === 'response_item' && q.type === 'message' && q.role === 'user') {
      messages.push(...typed(q.content, 'input_text'));
    }
  }
  return { own: true, ...(id ? { id } : {}), ...(project ? { project } : {}), prompts: events.length ? events : messages };
}

const codex: OutsideReader = {
  cli: 'codex',
  folders: (env, home) => [join(env.CODEX_HOME?.trim() || join(home, '.codex'), 'sessions')],
  shared: true,
  marked: true,
  async list(root, since) {
    // Only the day folders from the day before `since` on (Codex names them by local date).
    const from = new Date(since - 86_400_000);
    const day = (y: number, m: number, d: number) => y * 10_000 + m * 100 + d;
    const first = since > 0 ? day(from.getFullYear(), from.getMonth() + 1, from.getDate()) : 0;
    const days = (await dirsBelow(root, 3)).filter((dir) => {
      const m = /(\d{4})[\\/](\d{2})[\\/](\d{2})$/.exec(dir);
      return m && day(Number(m[1]), Number(m[2]), Number(m[3])) >= first;
    });
    const files = await filesSince(days, since, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'));
    return files.map((f) => ({
      cli: 'codex' as const,
      at: f.at,
      async read(after) {
        const parts = await readParts(f.path);
        if (!parts) return { own: false, prompts: [] };
        return codexPrompts(parts.head, tailLines(parts.tail, parts.whole), after);
      },
    }));
  },
};

// --- GitHub Copilot CLI (1.0.112, 1.0.114) --------------------------------------------------------------

/**
 * The client that started a Copilot session, from its `workspace.yaml` (`client_name:`, an unindented key:
 * a session's name is a block indented below its own key, so a prompt cannot write one): `github/cli` for
 * the user's own runs, `github/acp` for an ACP client that gives no name (as Harness Relay connects).
 */
export function copilotClient(yaml: string): string | undefined {
  const m = /^client_name:[ \t]*(\S.*?)[ \t]*$/m.exec(yaml);
  return m ? m[1]!.replace(/^(['"])(.*)\1$/, '$2') : undefined;
}

/**
 * The prompts the user typed in a Copilot session (`events.jsonl`): its root `user.message` events, as typed
 * (`data.content`, not the `transformedContent` Copilot adds its context to), without a subagent's, a
 * skill's or an empty autopilot continuation; with its folder and id from its first line (`session.start`).
 */
export function copilotPrompts(head: string, lines: readonly string[], since = 0): SessionRead {
  const first = parse(head.slice(0, Math.max(0, head.indexOf('\n'))) || head);
  const start = first?.type === 'session.start' ? first.data : undefined;
  const id = typeof start?.sessionId === 'string' ? start.sessionId : undefined;
  const project = typeof start?.context?.cwd === 'string' ? start.context.cwd : undefined;
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.type !== 'user.message' || !e.data || typeof e.data !== 'object') continue;
    const d = e.data;
    if (d.source != null || e.agentId != null || d.agentId != null || d.parentToolCallId != null) continue;
    if (since && timeOf(e.timestamp) <= since) continue;
    const text = typeof d.content === 'string' ? d.content.trim() : '';
    if (!text || text.startsWith('<skill-context') || ADDED.test(text)) continue;
    prompts.push(text);
  }
  return {
    own: true,
    ...(id ? { id } : {}),
    ...(project ? { project } : {}),
    ...(start?.startTime ? { started: timeOf(start.startTime) } : {}),
    prompts,
  };
}

const copilot: OutsideReader = {
  cli: 'copilot',
  folders: (env, home) => [join(env.COPILOT_HOME?.trim() || join(home, '.copilot'), 'session-state')],
  shared: true,
  marked: false,
  async list(root, since) {
    // A folder of each session (a flat `<id>.jsonl` from older versions too).
    const dirs = (await dirsBelow(root, 1)).map((dir) => ({ dir, file: join(dir, 'events.jsonl') }));
    const flat = await filesSince([root], since, (n) => n.endsWith('.jsonl'));
    const inDirs = (await Promise.all(dirs.map(async (d) => ({ ...d, at: await mtimeOf(d.file) })))).filter((d) => d.at > since);
    const all = [
      ...inDirs.map((d) => ({ path: d.file, yaml: join(d.dir, 'workspace.yaml'), id: baseName(d.dir), at: d.at })),
      ...flat.map((f) => ({ path: f.path, yaml: undefined, id: baseName(f.path).replace(/\.jsonl$/, ''), at: f.at })),
    ].sort((a, b) => b.at - a.at);
    return all.map((f) => ({
      cli: 'copilot' as const,
      at: f.at,
      async read(after) {
        const client = f.yaml ? copilotClient((await readParts(f.yaml, true))?.head ?? '') : undefined;
        // Started by an ACP client with no name: Harness Relay's runs (any such client's).
        if (client === 'github/acp') return { own: false, prompts: [] };
        const parts = await readParts(f.path);
        if (!parts) return { own: false, prompts: [] };
        const read = copilotPrompts(parts.head, tailLines(parts.tail, parts.whole), after);
        return { ...read, id: read.id ?? f.id, ...(client ? { marked: true } : {}) };
      },
    }));
  },
};

// --- Muse Code (1.4.18, 1.4.23) --------------------------------------------------------------------------

/**
 * The prompts the user typed in a Muse Code session (`session.jsonl`): its `runtime.user_intent.accepted`
 * records of the session itself, on the main surface, as chat (not a skill's or a plugin's command), their
 * text blocks joined; none (`own: false`) for one an ACP client opened (`client_info_name`, `tbh_acp` for
 * every ACP client, Harness Relay's runs among them: Muse's own UI and `muse exec` give none), `marked`
 * when its opening record was read.
 */
export function musePrompts(id: string, head: readonly string[], lines: readonly string[], since = 0): SessionRead {
  let marked = false;
  let project: string | undefined;
  for (const line of head) {
    const e = parse(line);
    if (!e) continue;
    if (e.payload_type === 'session.opened.observed') {
      marked = true;
      if (e.payload?.record?.client_info_name) return { own: false, marked: true, prompts: [] };
    } else if (e.payload_type === 'runtime.session.metadata' && typeof e.payload?.record?.workspace_root === 'string') {
      project = e.payload.record.workspace_root;
    }
  }
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.payload_type !== 'runtime.user_intent.accepted') continue;
    if (e.stream?.kind !== 'session' || e.stream?.id !== id) continue;
    const p = e.payload;
    if (!p || p.surface !== 'main' || p.semantic_kind?.kind !== 'chat') continue;
    if (since && timeOf(typeof e.recorded_at === 'number' ? e.recorded_at / 1000 : e.recorded_at) <= since) continue;
    const text = (Array.isArray(p.refill_blocks) ? p.refill_blocks : [])
      .flatMap((b: any) => (b && b.kind === 'text' && typeof b.text === 'string' ? [b.text as string] : []))
      .join('\n')
      .trim();
    if (text && !ADDED.test(text)) prompts.push(text);
  }
  return { own: true, id, ...(marked ? { marked } : {}), ...(project ? { project } : {}), prompts };
}

const muse: OutsideReader = {
  cli: 'muse',
  folders: (env, home) => [join(env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share'), 'muse', 'sessions')],
  shared: true,
  marked: false,
  async list(root, since) {
    // `YYYY/MM/DD/<id>/session.jsonl`, by the day it began: a session resumed later grows in place, so every
    // one is looked at by when its file changed (a subagent's, one folder further down, is not).
    const days = (await dirsBelow(root, 3)).filter((d) => /\d{4}[\\/]\d{2}[\\/]\d{2}$/.test(d));
    const sessions = (await Promise.all(days.map((d) => dirsBelow(d, 1)))).flat();
    const files = (await Promise.all(sessions.map(async (dir) => ({ dir, at: await mtimeOf(join(dir, 'session.jsonl')) }))))
      .filter((f) => f.at > since)
      .sort((a, b) => b.at - a.at);
    return files.map((f) => ({
      cli: 'muse' as const,
      at: f.at,
      async read(after) {
        const parts = await readParts(join(f.dir, 'session.jsonl'));
        if (!parts) return { own: false, prompts: [] };
        return musePrompts(baseName(f.dir), headLines(parts.head, parts.whole), tailLines(parts.tail, parts.whole), after);
      },
    }));
  },
};

// --- Pi (1.5.1) ------------------------------------------------------------------------------------------

/** A prompt Pi stored with a skill's text before it (`<skill name=… location=…>…</skill>`): the user's words after it. */
const PI_SKILL = /^<skill name="[^"]*" location="[^"]*">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/;

/**
 * The prompts the user typed in a Pi session (`<time>_<id>.jsonl`): its `message` entries of role `user`,
 * without a skill's text before them; with its id and folder from its first line (the `session` header). A
 * fork copies its parent's entries: only those after it began are its own.
 */
export function piPrompts(head: string, lines: readonly string[], since = 0): SessionRead {
  const first = parse(head.slice(0, Math.max(0, head.indexOf('\n'))) || head);
  const header = first?.type === 'session' ? first : undefined;
  const id = typeof header?.id === 'string' ? header.id : undefined;
  const project = typeof header?.cwd === 'string' ? header.cwd : undefined;
  const began = header?.parentSession ? timeOf(header.timestamp) : 0;
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.type !== 'message' || e.message?.role !== 'user') continue;
    const at = timeOf(e.timestamp) || timeOf(e.message.timestamp);
    if ((since && at <= since) || (began && at <= began)) continue;
    const content = e.message.content;
    const raw =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.flatMap((b: any) => (b && b.type === 'text' && typeof b.text === 'string' ? [b.text as string] : [])).join('\n')
          : '';
    const skill = PI_SKILL.exec(raw);
    const text = (skill ? (skill[1] ?? '') : raw).trim();
    if (text && !ADDED.test(text)) prompts.push(text);
  }
  return { own: true, ...(id ? { id } : {}), ...(project ? { project } : {}), prompts };
}

/** Pi's settings' `sessionDir`, where the user moved its sessions (the global settings only). */
function piSessionDir(agentDir: string, home: string): string | undefined {
  try {
    const v = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8')) as { sessionDir?: unknown };
    if (typeof v?.sessionDir !== 'string' || !v.sessionDir.trim()) return undefined;
    const dir = v.sessionDir.trim();
    return dir === '~' || dir.startsWith('~/') ? join(home, dir.slice(1)) : isAbsolute(dir) ? dir : join(agentDir, dir);
  } catch {
    return undefined;
  }
}

const pi: OutsideReader = {
  cli: 'pi',
  folders: (env, home) => {
    const own = env.PI_CODING_AGENT_SESSION_DIR?.trim();
    if (own) return [own];
    const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(home, '.pi', 'agent');
    return [piSessionDir(agentDir, home) ?? join(agentDir, 'sessions')];
  },
  // Harness Relay runs Pi with a session folder of its own (`PI_CODING_AGENT_SESSION_DIR`), never the user's.
  shared: false,
  marked: false,
  async list(root, since) {
    // `--<project>--/<time>_<id>.jsonl`, or flat in a folder the user chose (a subagent's further down).
    const files = await filesSince([root, ...(await dirsBelow(root, 1))], since, (n) => n.endsWith('.jsonl'));
    return files.map((f) => ({
      cli: 'pi' as const,
      at: f.at,
      async read(after) {
        const parts = await readParts(f.path);
        if (!parts) return { own: false, prompts: [] };
        return piPrompts(parts.head, tailLines(parts.tail, parts.whole), after);
      },
    }));
  },
};

// --- Grok (1.0.77–1.0.92) --------------------------------------------------------------------------------

/** The sandbox profile Harness Relay gives Grok below full access (`GROK_SANDBOX`). */
const GROK_RELAY_PROFILE = /^harness-relay(-[0-9a-f]{12})?$/;
/** The kinds of Grok sessions no one typed in: a subagent's, and `grok -p`'s (a program's). */
const GROK_NOT_TYPED = new Set(['subagent', 'subagent_resume', 'subagent_fork', 'headless']);

/**
 * The prompts the user typed in each Grok session of one project, from the project's `prompt_history.jsonl`
 * (rows `{timestamp, session_id, prompt, is_bash}`: what was typed, never a subagent's or Grok's own), by
 * session, the oldest first; a `!command` (`is_bash`) left out.
 */
export function grokHistory(lines: readonly string[], since = 0): Map<string, { at: number; prompts: string[] }> {
  const out = new Map<string, { at: number; prompts: string[] }>();
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.is_bash === true || typeof e.session_id !== 'string' || typeof e.prompt !== 'string') continue;
    const at = timeOf(e.timestamp);
    if (since && at <= since) continue;
    const text = e.prompt.trim();
    if (!text || ADDED.test(text)) continue;
    const s = out.get(e.session_id) ?? { at: 0, prompts: [] };
    s.prompts.push(text);
    s.at = Math.max(s.at, at);
    out.set(e.session_id, s);
  }
  return out;
}

/**
 * Whether a Grok session is one no one typed in, from its `summary.json` and `system_prompt.txt`: a
 * subagent's or `grok -p`'s, one in Harness Relay's sandbox profile, or one given project rules from outside
 * (`<human_rules>`: Harness Relay passes its rules so in every run; the user's own `grok --rules` too).
 * Undefined when neither file could be read (it cannot be told).
 */
export function grokProgramRun(summary: Record<string, any> | undefined, systemPrompt: string | undefined): boolean | undefined {
  if (!summary && systemPrompt === undefined) return undefined;
  if (summary) {
    if (typeof summary.session_kind === 'string' && GROK_NOT_TYPED.has(summary.session_kind)) return true;
    if (typeof summary.sandbox_profile === 'string' && GROK_RELAY_PROFILE.test(summary.sandbox_profile)) return true;
  }
  return Boolean(systemPrompt?.includes('<human_rules>'));
}

const grok: OutsideReader = {
  cli: 'grok',
  folders: (env, home) => [join(env.GROK_HOME?.trim() || join(home, '.grok'), 'sessions')],
  shared: true,
  marked: false,
  async list(root, since) {
    const out: Candidate[] = [];
    for (const group of await dirsBelow(root, 1)) {
      const history = join(group, 'prompt_history.jsonl');
      if ((await mtimeOf(history)) <= since) continue;
      const parts = await readParts(history);
      if (!parts) continue;
      let project: string | undefined;
      try {
        project = decodeURIComponent(baseName(group));
      } catch {
        project = undefined;
      }
      for (const [id, typedIn] of grokHistory(tailLines(parts.tail, parts.whole), since)) {
        out.push({
          cli: 'grok',
          at: typedIn.at,
          async read(after) {
            const dir = join(group, id);
            const summaryText = (await readParts(join(dir, 'summary.json')))?.tail;
            const summary = summaryText ? parse(summaryText.trim()) : undefined;
            const systemPrompt = (await readParts(join(dir, 'system_prompt.txt'), true))?.head;
            const program = grokProgramRun(summary, systemPrompt);
            if (program) return { own: false, marked: true, prompts: [] };
            const cwd = typeof summary?.info?.cwd === 'string' ? summary.info.cwd : project;
            const prompts =
              after > since ? [...(grokHistory(tailLines(parts.tail, parts.whole), after).get(id)?.prompts ?? [])] : typedIn.prompts;
            return { own: true, id, ...(program === false ? { marked: true } : {}), ...(cwd ? { project: cwd } : {}), prompts };
          },
        });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  },
};

// --- Cursor (cursor-agent 2026.11.11) --------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The time of Cursor's `<timestamp>Monday, Nov 30, 2026, 2:08 PM (UTC+8)</timestamp>` (to the minute); 0 when unreadable. */
export function cursorTime(text: string): number {
  const m =
    /<timestamp>[^,<]*,\s*([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),\s*(\d{4}),\s*(\d{1,2}):(\d{2})\s*([AP]M)\s*\(UTC([+-]\d{1,2})(?::?(\d{2}))?\)<\/timestamp>/.exec(
      text,
    );
  if (!m) return 0;
  const month = MONTHS.indexOf(m[1]!);
  if (month < 0) return 0;
  const hour = (Number(m[4]) % 12) + (m[6] === 'PM' ? 12 : 0);
  const offset = Number(m[7]) * 60 + Math.sign(Number(m[7]) || 1) * Number(m[8] ?? 0);
  return Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offset * 60_000;
}

/**
 * The prompts the user typed in a Cursor transcript (`agent-transcripts/<id>/<id>.jsonl`): the user lines'
 * `<user_query>`, not a notification or the context Cursor adds (a string, or text with no query); none
 * (`own: false`) for one Harness Relay's briefing opens. A prompt whose time cannot be read counts as `at`.
 */
export function cursorPrompts(lines: readonly string[], since: number, at: number): SessionRead {
  const prompts: string[] = [];
  for (const line of lines) {
    const e = parse(line);
    if (!e || e.role !== 'user' || !Array.isArray(e.message?.content)) continue;
    for (const part of e.message.content) {
      if (!part || part.type !== 'text' || typeof part.text !== 'string') continue;
      const q = /<user_query>\n?([\s\S]*?)\n?<\/user_query>/.exec(part.text);
      if (!q) continue;
      const text = q[1]!.trim();
      if (text.startsWith('<harness-relay-briefing>')) return { own: false, marked: true, prompts: [] };
      const when = cursorTime(part.text) || at;
      if (since && when <= since) continue;
      if (text && !ADDED.test(text)) prompts.push(text);
    }
  }
  return { own: true, prompts };
}

const cursor: OutsideReader = {
  cli: 'cursor',
  folders: (env, home) => [join(env.CURSOR_DATA_DIR?.trim() || join(home, '.cursor'), 'projects')],
  // Harness Relay's runs keep their sessions in a config folder of their own and write no transcript.
  shared: false,
  marked: false,
  async list(root, since) {
    // `<project>/agent-transcripts/<id>/<id>.jsonl` (a subagent's in `subagents/` below, left out).
    const transcripts = (await Promise.all((await dirsBelow(root, 1)).map((p) => dirsBelow(join(p, 'agent-transcripts'), 1)))).flat();
    const files = (
      await Promise.all(
        transcripts.map(async (dir) => ({
          dir,
          file: join(dir, `${baseName(dir)}.jsonl`),
          at: await mtimeOf(join(dir, `${baseName(dir)}.jsonl`)),
        })),
      )
    )
      .filter((f) => f.at > since)
      .sort((a, b) => b.at - a.at);
    return files.map((f) => ({
      cli: 'cursor' as const,
      at: f.at,
      async read(after) {
        const parts = await readParts(f.file);
        if (!parts) return { own: false, prompts: [] };
        return { ...cursorPrompts(tailLines(parts.tail, parts.whole), after, f.at), id: baseName(f.dir) };
      },
    }));
  },
};

// --- Antigravity (agy 1.5.6–1.5.15) ----------------------------------------------------------------------

/**
 * The prompts the user typed in an Antigravity conversation, from its plain transcript
 * (`brain/<id>/.system_generated/logs/transcript.jsonl`): its `USER_INPUT` rows the user wrote
 * (`USER_EXPLICIT`), the request inside agy's envelope (`<USER_REQUEST>…</USER_REQUEST>` and the metadata
 * after it). agy marks nothing of who started a conversation: the list of Harness Relay's runs, and their
 * age, tell (`outsideHistory.ts`).
 */
export function antigravityPrompts(lines: readonly string[], since = 0): SessionRead {
  const prompts: string[] = [];
  let started: number | undefined;
  for (const line of lines) {
    const e = parse(line);
    if (!e) continue;
    const at = timeOf(e.created_at);
    if (at && (started === undefined || at < started)) started = at;
    if (e.type !== 'USER_INPUT' || e.source !== 'USER_EXPLICIT' || typeof e.content !== 'string') continue;
    if (since && at <= since) continue;
    const envelope = /^\s*<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(e.content);
    const text = (envelope ? envelope[1]! : e.content).trim();
    if (text && !ADDED.test(text)) prompts.push(text);
  }
  return { own: true, ...(started ? { started } : {}), prompts };
}

const antigravity: OutsideReader = {
  cli: 'antigravity',
  folders: (_env, home) => [join(home, '.gemini', 'antigravity-cli', 'brain')],
  shared: true,
  marked: false,
  async list(root, since) {
    const files = (
      await Promise.all(
        (await dirsBelow(root, 1)).map(async (dir) => {
          const file = join(dir, '.system_generated', 'logs', 'transcript.jsonl');
          return { dir, file, at: await mtimeOf(file) };
        }),
      )
    )
      .filter((f) => f.at > since)
      .sort((a, b) => b.at - a.at);
    return files.map((f) => ({
      cli: 'antigravity' as const,
      at: f.at,
      async read(after) {
        const parts = await readParts(f.file);
        if (!parts) return { own: false, prompts: [] };
        // Its start: the first line's time, when the file was read from its start.
        const read = antigravityPrompts(tailLines(parts.tail, parts.whole), after);
        const first = parse(headLines(parts.head, parts.whole)[0] ?? '');
        const started = timeOf(first?.created_at) || read.started;
        return { ...read, id: baseName(f.dir), ...(started ? { started } : {}) };
      },
    }));
  },
};

// --- OpenCode (1.19.5) -----------------------------------------------------------------------------------

/** The prompts the user typed in OpenCode sessions, by session: user messages' text parts, not those OpenCode added (`synthetic`). */
export function opencodePrompts(db: DatabaseLike, sessionId: string, since: number): string[] {
  const rows = db
    .prepare(
      `SELECT json_extract(p.data, '$.text') AS text FROM message m JOIN part p ON p.message_id = m.id
       WHERE m.session_id = ? AND m.time_created > ?
         AND json_extract(m.data, '$.role') = 'user' AND json_extract(p.data, '$.type') = 'text'
         AND coalesce(json_extract(p.data, '$.synthetic'), 0) = 0 AND coalesce(json_extract(p.data, '$.ignored'), 0) = 0
       ORDER BY m.time_created, p.id`,
    )
    .all(sessionId, since) as { text: unknown }[];
  return rows.flatMap((r) => {
    // `opencode run` quotes a prompt that has spaces in it.
    const text =
      typeof r.text === 'string'
        ? r.text
            .trim()
            .replace(/^"([\s\S]*)"$/, '$1')
            .trim()
        : '';
    return text && !ADDED.test(text) ? [text] : [];
  });
}

const opencode: OutsideReader = {
  cli: 'opencode',
  folders: (env, home) => {
    const db = env.OPENCODE_DB?.trim();
    if (db && isAbsolute(db)) return [db];
    const data = join(env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share'), 'opencode');
    return [db && db !== ':memory:' ? join(data, db) : join(data, 'opencode.db')];
  },
  // Harness Relay runs OpenCode in a data folder of its own (`XDG_DATA_HOME`), never the user's.
  shared: false,
  marked: false,
  async list(db, since) {
    if ((await databaseTime(db)) <= since) return [];
    // Sessions the user started (a subagent's has a parent), changed since `since`.
    const sessions = withDatabase(
      db,
      [] as { id: string; directory: unknown; at: number }[],
      (d) =>
        d
          .prepare(
            'SELECT id, directory, time_updated AS at FROM session WHERE parent_id IS NULL AND time_updated > ? ORDER BY time_updated DESC',
          )
          .all(since) as {
          id: string;
          directory: unknown;
          at: number;
        }[],
    );
    return sessions.map((s) => ({
      cli: 'opencode' as const,
      at: s.at,
      async read(after) {
        const prompts = withDatabase(db, [] as string[], (d) => opencodePrompts(d, s.id, after));
        return { own: true, id: s.id, ...(typeof s.directory === 'string' ? { project: s.directory } : {}), prompts };
      },
    }));
  },
};

// --- Goose (1.58.1, its database's schema 17) ------------------------------------------------------------

/** The Goose sessions the user typed in themselves (not a subagent's, a scheduled or hidden one, nor a recipe's). */
const GOOSE_TYPED = ['user', 'acp', 'terminal', 'gateway'];

/**
 * The prompts the user typed in a Goose session: user messages' text blocks, not the turn context Goose
 * adds before each turn, what it hides from the user, a compaction's summary or a tool's result.
 */
export function goosePrompts(db: DatabaseLike, sessionId: string, since: number): string[] {
  const rows = db
    .prepare(
      `SELECT json_extract(b.value, '$.text') AS text FROM messages m, json_each(m.content_json) b
       WHERE m.session_id = ? AND m.role = 'user' AND m.created_timestamp * 1000 > ?
         AND coalesce(json_extract(m.metadata_json, '$.userVisible'), 1) = 1
         AND coalesce(json_extract(m.metadata_json, '$.turnContext'), 0) = 0
         AND coalesce(json_extract(m.metadata_json, '$.compactionSummary'), 0) = 0
         AND json_extract(b.value, '$.type') = 'text'
       ORDER BY m.id`,
    )
    .all(sessionId, since) as { text: unknown }[];
  return rows.flatMap((r) => {
    const text = typeof r.text === 'string' ? r.text.trim() : '';
    return text && !ADDED.test(text) ? [text] : [];
  });
}

const goose: OutsideReader = {
  cli: 'goose',
  folders: (env, home, platform) => {
    const root = env.GOOSE_PATH_ROOT?.trim();
    if (root) return [join(root, 'data', 'sessions', 'sessions.db')];
    if (platform === 'win32')
      return [join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'data', 'sessions', 'sessions.db')];
    return [join(env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share'), 'goose', 'sessions', 'sessions.db')];
  },
  // Harness Relay runs Goose with a home of its own (`HOME`, `GOOSE_PATH_ROOT`), never the user's.
  shared: false,
  marked: false,
  async list(db, since) {
    if ((await databaseTime(db)) <= since) return [];
    const sessions = withDatabase(db, [] as { id: string; working_dir: unknown; updated: string }[], (d) => {
      const columns = new Set((d.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name));
      const only = [
        `session_type IN (${GOOSE_TYPED.map(() => '?').join(', ')})`,
        ...(columns.has('parent_session_id') ? ['parent_session_id IS NULL'] : []),
        ...(columns.has('recipe_json') ? ["(recipe_json IS NULL OR recipe_json = '')"] : []),
      ].join(' AND ');
      return d
        .prepare(
          `SELECT id, working_dir, updated_at AS updated FROM sessions WHERE ${only} AND updated_at > datetime(? / 1000, 'unixepoch') ORDER BY updated_at DESC`,
        )
        .all(...GOOSE_TYPED, since) as { id: string; working_dir: unknown; updated: string }[];
    });
    return sessions.map((s) => ({
      cli: 'goose' as const,
      // `YYYY-MM-DD HH:MM:SS`, in UTC.
      at: Date.parse(`${s.updated.replace(' ', 'T')}Z`) || since + 1,
      async read(after) {
        const prompts = withDatabase(db, [] as string[], (d) => goosePrompts(d, s.id, after));
        return { own: true, id: s.id, ...(typeof s.working_dir === 'string' ? { project: s.working_dir } : {}), prompts };
      },
    }));
  },
};

// --- Cline (the CLI, 3.0.76) -----------------------------------------------------------------------------

/** A Cline messages file larger than this is not read (it is one JSON object, read whole). */
export const CLINE_MAX_BYTES = 8 * 1024 * 1024;
/** What Cline adds as a user's message of its own (`metadata.kind`). */
const CLINE_ADDED_KINDS = new Set([
  'auto_compaction',
  'compaction_budget_emergency',
  'completion_reminder',
  'loop_detection_notice',
  'manual_compaction',
  'mistake_stop_notice',
  'recovery_notice',
  'compaction',
  'compaction_summary',
]);

/**
 * The prompts the user typed in a Cline session (`<id>.messages.json`): what Cline wraps as
 * `<user_input mode="…">` (without the mode notice inside it), not a slash command, a reminder or notice
 * Cline adds, or a tool's result.
 */
export function clinePrompts(file: Record<string, any>, since = 0): string[] {
  const out: string[] = [];
  for (const m of Array.isArray(file.messages) ? file.messages : []) {
    if (!m || m.role !== 'user' || !Array.isArray(m.content)) continue;
    const meta = m.metadata && typeof m.metadata === 'object' ? m.metadata : {};
    if (meta.userRunSpan === 0 || CLINE_ADDED_KINDS.has(meta.kind) || ['system', 'status', 'error'].includes(meta.displayRole)) continue;
    if (since && timeOf(m.ts) <= since) continue;
    for (const b of m.content) {
      if (!b || b.type !== 'text' || typeof b.text !== 'string') continue;
      const input = /<user_input(?:\s[^>]*)?>([\s\S]*?)<\/user_input>/.exec(b.text);
      if (!input) continue;
      const text = input[1]!.replace(/<mode_notice>[\s\S]*?<\/mode_notice>/g, '').trim();
      if (text && !ADDED.test(text)) out.push(text);
    }
  }
  return out;
}

const cline: OutsideReader = {
  cli: 'cline',
  folders: (env, home) => {
    const own = env.CLINE_SESSION_DATA_DIR?.trim();
    if (own) return [own];
    const data = env.CLINE_DATA_DIR?.trim() || join(env.CLINE_DIR?.trim() || join(home, '.cline'), 'data');
    return [join(data, 'sessions')];
  },
  // Harness Relay runs Cline with a data folder of its own (`CLINE_DATA_DIR`), never the user's.
  shared: false,
  marked: false,
  async list(root, since) {
    const dirs = (await dirsBelow(root, 1)).filter((d) => /^[\w.-]+$/.test(baseName(d)));
    const files = (
      await Promise.all(
        dirs.map(async (dir) => ({
          dir,
          file: join(dir, `${baseName(dir)}.messages.json`),
          at: await mtimeOf(join(dir, `${baseName(dir)}.messages.json`)),
        })),
      )
    )
      .filter((f) => f.at > since)
      .sort((a, b) => b.at - a.at);
    return files.map((f) => ({
      cli: 'cline' as const,
      at: f.at,
      async read(after) {
        const text = await readWhole(f.file, CLINE_MAX_BYTES);
        const file = text ? parse(text) : undefined;
        // A subagent's, or a teammate's, is not the user's.
        if (!file || (file.agent !== undefined && file.agent !== 'lead') || file.origin?.source === 'subagent')
          return { own: false, prompts: [] };
        const meta = parse((await readWhole(join(f.dir, `${baseName(f.dir)}.json`), 1024 * 1024)) ?? '');
        if (meta && (meta.source === 'subagent' || meta.is_subagent === true || meta.parent_session_id)) return { own: false, prompts: [] };
        const project = typeof meta?.cwd === 'string' ? meta.cwd : undefined;
        return { own: true, id: baseName(f.dir), ...(project ? { project } : {}), prompts: clinePrompts(file, after) };
      },
    }));
  },
};

// --- OpenHands (the CLI 1.16.0, its SDK 1.21.0) ----------------------------------------------------------

/** Events of a conversation read at most, the latest first. */
const OPENHANDS_EVENTS = 400;
/** Text the OpenHands CLI or its SDK sends as the user's, which the user did not type. */
const OPENHANDS_ADDED =
  /^(\[BEGIN USER PROVIDED ADDITIONAL (CONTEXT|RESOURCE)|User provided image with unsupported format|Starting this session with file context\.|Your last response did not include a function call or a message\.|Parameter '[^']*' (is not allowed|is expected)|Missing required parameters for function|Function '[^']*' not found in available tools)/;

/** The text the user typed in one OpenHands event, or none: a user's `MessageEvent` (no other sender's), its text items. */
export function openhandsPrompt(e: Record<string, any>): string | undefined {
  if (e.kind !== 'MessageEvent' || e.source !== 'user' || e.sender != null || e.llm_message?.role !== 'user') return undefined;
  const items: unknown[] = Array.isArray(e.llm_message.content) ? e.llm_message.content : [];
  const text = items
    .flatMap((c: any) =>
      c && c.type === 'text' && typeof c.text === 'string' && !OPENHANDS_ADDED.test(c.text.trim()) ? [c.text as string] : [],
    )
    .join('\n')
    .trim();
  return text && !ADDED.test(text) ? text : undefined;
}

const openhands: OutsideReader = {
  cli: 'openhands',
  folders: (env, home) => [
    env.OPENHANDS_CONVERSATIONS_DIR?.trim() || join(env.OPENHANDS_PERSISTENCE_DIR?.trim() || join(home, '.openhands'), 'conversations'),
  ],
  // Harness Relay runs OpenHands with a conversations folder and a home of its own, never the user's.
  shared: false,
  marked: false,
  async list(root, since) {
    // A conversation's `events/` folder changes with each event (a subagent's are further down).
    const convs = (await Promise.all((await dirsBelow(root, 1)).map(async (dir) => ({ dir, at: await mtimeOf(join(dir, 'events')) }))))
      .filter((c) => c.at > since)
      .sort((a, b) => b.at - a.at);
    return convs.map((c) => ({
      cli: 'openhands' as const,
      at: c.at,
      async read(after) {
        const events = join(c.dir, 'events');
        const names = (await entries(events, 'file'))
          .filter((n) => /^event-\d+-[\w-]+\.json$/.test(n))
          .sort()
          .reverse()
          .slice(0, OPENHANDS_EVENTS);
        const prompts: string[] = [];
        for (const name of names) {
          // Their times are the computer's local time, without a zone: the files' times say when.
          if ((await mtimeOf(join(events, name))) <= after) break;
          const e = parse((await readWhole(join(events, name), 1024 * 1024)) ?? '');
          const text = e && openhandsPrompt(e);
          if (text) prompts.unshift(text);
        }
        const state = parse((await readWhole(join(c.dir, 'base_state.json'), 8 * 1024 * 1024)) ?? '');
        const project = typeof state?.workspace?.working_dir === 'string' ? state.workspace.working_dir : undefined;
        return { own: true, ...(typeof state?.id === 'string' ? { id: state.id } : {}), ...(project ? { project } : {}), prompts };
      },
    }));
  },
};

/** What the readers ask of a database (`node:sqlite`'s `DatabaseSync`, or a test's). */
type DatabaseLike = Pick<DatabaseSync, 'prepare'>;

/** The last part of a path, on any system. */
const baseName = (path: string) => path.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '');

/** Every CLI whose sessions outside Harness Relay can be read. */
export const READERS: readonly OutsideReader[] = [
  claude,
  codex,
  grok,
  cursor,
  antigravity,
  copilot,
  muse,
  opencode,
  goose,
  cline,
  openhands,
  pi,
];
