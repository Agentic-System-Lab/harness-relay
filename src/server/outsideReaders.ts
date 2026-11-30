import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  ADDED,
  dirsBelow,
  filesSince,
  headLines,
  mtimeOf,
  parse,
  readParts,
  tailLines,
  timeOf,
  typed,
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

/** The last part of a path, on any system. */
const baseName = (path: string) => path.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '');

/** Every CLI whose sessions outside Harness Relay can be read. */
export const READERS: readonly OutsideReader[] = [claude, codex, copilot, muse, pi];
