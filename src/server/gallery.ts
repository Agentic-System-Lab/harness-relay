// Shared templates and the template gallery. A template goes to other people as a file of its own
// (`SharedTemplate`, JSON) or through the gallery: a website of its own (a Cloudflare Worker, its
// templates in D1; the repository Agentic-System-Lab/harness-relay-templates) where people read the
// templates others made. Harness Relay talks to the gallery's API from the server, at the gallery's own
// address only: it reads its index and templates, and sends a template of the user's there, without
// an account. The gallery answers with a key, kept here in the credential store (`published.ts`), that
// lets this computer send updates and take the template down; a maintainer reviews each revision
// before it is published. A template loaded from the gallery or a file is copied into the user's own.

import {
  GALLERY_AUTHOR_MAX,
  GALLERY_ID_RE,
  GALLERY_INDEX_FORMAT,
  GALLERY_NOT_FOUND,
  LANGS,
  SHARED_TEMPLATE_FORMAT,
  SHARED_TEMPLATE_MAX_BYTES,
  SHARED_TEMPLATE_VERSION,
  type GalleryEntry,
  type GalleryState,
  type Lang,
  type Mode,
  type SharedTemplate,
  type SharedTemplateAgent,
  type TeamPreset,
  type TemplateGallery,
  type TemplateImportInput,
  type TemplatePreview,
  type TemplateSource,
} from '../shared/types';
import { HttpError } from './errors';
import { t } from './i18n';
import { MODES, validateAgents } from './validate';

/** The longest a template's name and description may be, as the template editor has them. */
export const TEMPLATE_NAME_MAX = 100;
export const TEMPLATE_DESCRIPTION_MAX = 2000;

/** The most the gallery's index may hold, and how many templates of it are read. */
const INDEX_MAX_BYTES = 4_000_000;
const INDEX_MAX_TEMPLATES = 2000;
/** The most any other answer of the gallery's may hold. */
const ANSWER_MAX_BYTES = 100_000;
/** How long a call to the gallery may take, and how long its index is kept. */
const FETCH_TIMEOUT_MS = 15_000;
const INDEX_TTL_MS = 5 * 60_000;

/** Characters an author's name may not have: it is shown on one line. */
const NOT_IN_AUTHOR = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u;

/** An author's name as the gallery shows it (spaces collapsed, one line, 1–40 characters), else undefined. */
export function authorName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.replace(/\s+/g, ' ').trim();
  return name && [...name].length <= GALLERY_AUTHOR_MAX && !NOT_IN_AUTHOR.test(name) ? name : undefined;
}

function badField(field: string): never {
  throw new HttpError(400, t().templateBadField(field));
}

/** A string field of at most `max` characters, trimmed; absent or blank = undefined. */
function optText(v: unknown, field: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') badField(field);
  const s = v.trim();
  if ([...s].length > max) badField(field);
  return s || undefined;
}

/** A whole number from `min` to `max`, else the field is not valid. */
function whole(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) badField(field);
  return v;
}

// --- The shared template's file ------------------------------------------------------------

/**
 * A template of the user's as it is shared: its members and how they take turns, written in `lang`.
 * Its accounts, tool library exceptions and file permission stay on this computer.
 */
export function toSharedTemplate(p: TeamPreset, lang: Lang): SharedTemplate {
  return {
    format: SHARED_TEMPLATE_FORMAT,
    version: SHARED_TEMPLATE_VERSION,
    name: p.name,
    ...(p.description ? { description: p.description } : {}),
    lang,
    settings: { mode: p.settings.mode, rounds: p.settings.rounds, maxHops: p.settings.maxHops },
    agents: p.agents.map((a) => ({
      name: a.name,
      provider: a.provider,
      role: a.role,
      ...(a.model ? { model: a.model } : {}),
      ...(a.effort ? { effort: a.effort } : {}),
    })),
  };
}

/** A shared template as JSON, as its file holds it. */
export function sharedTemplateJson(template: SharedTemplate): string {
  return `${JSON.stringify(template, null, 2)}\n`;
}

/**
 * A shared template from its file's text, checked as a template the user saves is (names, CLIs, the
 * team size `maxAgents`), with only the fields of the format kept. At most SHARED_TEMPLATE_MAX_BYTES
 * as compact JSON, as the gallery counts it (a file is indented, so it may be larger). Throws an
 * HttpError (400) that says what is wrong.
 */
export function parseSharedTemplate(text: string, maxAgents?: number): SharedTemplate {
  const tooLarge = () => new HttpError(400, t().templateTooLarge(SHARED_TEMPLATE_MAX_BYTES / 1000));
  if (Buffer.byteLength(text) > SHARED_TEMPLATE_MAX_BYTES * 2) throw tooLarge();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HttpError(400, t().templateNotJson);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, t().templateNotTemplate);
  const o = raw as Record<string, unknown>;
  if (o.format !== SHARED_TEMPLATE_FORMAT) throw new HttpError(400, t().templateNotTemplate);
  if (typeof o.version !== 'number' || !Number.isInteger(o.version) || o.version < 1) badField('version');
  if (o.version > SHARED_TEMPLATE_VERSION) throw new HttpError(400, t().templateTooNew);

  const name = optText(o.name, 'name', TEMPLATE_NAME_MAX);
  if (!name) badField('name');
  const description = optText(o.description, 'description', TEMPLATE_DESCRIPTION_MAX);
  const lang = LANGS.includes(o.lang as Lang) ? (o.lang as Lang) : undefined;

  const s = (o.settings ?? {}) as Record<string, unknown>;
  if (typeof s !== 'object' || Array.isArray(s)) badField('settings');
  if (!MODES.includes(s.mode as Mode)) badField('settings.mode');
  const settings = {
    mode: s.mode as Mode,
    rounds: s.rounds === undefined ? 1 : whole(s.rounds, 'settings.rounds', 1, 5),
    maxHops: s.maxHops === undefined ? 8 : whole(s.maxHops, 'settings.maxHops', 1, 30),
  };

  if (Array.isArray(o.agents)) {
    for (const [i, a] of o.agents.entries()) {
      const m = (a ?? {}) as Record<string, unknown>;
      if (typeof m !== 'object' || typeof m.name !== 'string' || typeof m.provider !== 'string') badField(`agents[${i}]`);
      for (const f of ['role', 'model', 'effort']) if (m[f] !== undefined && typeof m[f] !== 'string') badField(`agents[${i}].${f}`);
    }
  }
  // As a template the user saves is checked; ids, accounts and tools are not part of the format.
  const agents = validateAgents(o.agents, maxAgents).map<SharedTemplateAgent>((a) => ({
    name: a.name,
    provider: a.provider,
    role: a.role,
    ...(a.model ? { model: a.model } : {}),
    ...(a.effort ? { effort: a.effort } : {}),
  }));

  const template: SharedTemplate = {
    format: SHARED_TEMPLATE_FORMAT,
    version: SHARED_TEMPLATE_VERSION,
    name,
    ...(description ? { description } : {}),
    ...(lang ? { lang } : {}),
    settings,
    agents,
  };
  if (Buffer.byteLength(JSON.stringify(template)) > SHARED_TEMPLATE_MAX_BYTES) throw tooLarge();

  // What the gallery adds when it publishes the template.
  const id = typeof o.id === 'string' && GALLERY_ID_RE.test(o.id) ? o.id : undefined;
  const author = authorName(o.author);
  const publishedAt = typeof o.publishedAt === 'string' && !Number.isNaN(Date.parse(o.publishedAt)) ? o.publishedAt : undefined;

  return {
    ...template,
    ...(id ? { id } : {}),
    ...(author ? { author } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}

/** A loaded template as a template of the user's, with where it came from; `id` is its new id. */
export function presetFromShared(template: SharedTemplate, source: TemplateSource, id: string): TeamPreset {
  return {
    id,
    name: template.name,
    ...(template.description ? { description: template.description } : {}),
    // Member ids only need to be unique within the template.
    agents: template.agents.map((a, i) => ({ id: `m${i + 1}`, ...a })),
    // A template's permission is the conversation's to decide; it is kept at the safest.
    settings: { ...template.settings, permission: 'read-only' },
    source,
  };
}

// --- The gallery's addresses ---------------------------------------------------------------

/** The gallery's API. `base` is the gallery's website, ending in `/`. */
export const galleryIndexUrl = (base: string) => new URL('api/templates', base).href;
/** A published template in the gallery's API, and where its author's Harness Relay asks about it. */
export const galleryTemplateUrl = (base: string, id: string) => new URL(`api/templates/${id}`, base).href;
export const galleryStateUrl = (base: string, id: string) => new URL(`api/templates/${id}/state`, base).href;
/** A template's page in the gallery, to read it and to link to it. */
export const galleryPageUrl = (base: string, id: string) => new URL(`t/?id=${id}`, base).href;

/**
 * The gallery id a link names: a template's page in the gallery (`…/t/?id=<id>`, in any language), the
 * template in its API (`…/api/templates/<id>`), or the id alone. Only links into the gallery count:
 * nothing is ever read from the address the user gave, only from the gallery's own (`galleryTemplateUrl`).
 */
export function galleryIdOf(link: string, base: string): string | undefined {
  const text = link.trim();
  if (GALLERY_ID_RE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const home = new URL(base);
  if (url.origin !== home.origin || !url.pathname.startsWith(home.pathname)) return undefined;
  const id = url.searchParams.get('id') ?? /\/api\/templates\/([^/]+)$/.exec(url.pathname)?.[1];
  return id && GALLERY_ID_RE.test(id) ? id : undefined;
}

// --- Talking to the gallery ------------------------------------------------------------------

/** What the gallery answered: its status, and its JSON (undefined when there was none). */
interface Answer {
  status: number;
  body: unknown;
}

/** The gallery's own words for a refusal (`{ error, message }`), which `refusal()` puts in the user's. */
function said(a: Answer): { error?: string; message?: string } {
  const b = (a.body ?? {}) as { error?: unknown; message?: unknown };
  return {
    error: typeof b.error === 'string' ? b.error : undefined,
    message: typeof b.message === 'string' ? b.message.slice(0, 500) : undefined,
  };
}

/** The gallery's refusal as an HttpError for the user. */
function refusal(a: Answer): HttpError {
  const { error, message } = said(a);
  if (a.status === 404) return new HttpError(404, t().galleryNotFound, GALLERY_NOT_FOUND);
  if (a.status === 401) return new HttpError(409, t().galleryKeyRefused);
  if (a.status === 429) return new HttpError(429, t().galleryRateLimited);
  if (error === 'queue-full') return new HttpError(503, t().galleryBusy);
  if (a.status === 413) return new HttpError(413, t().templateTooLarge(SHARED_TEMPLATE_MAX_BYTES / 1000));
  if (a.status === 400 && message) return new HttpError(400, t().galleryRefused(message));
  return new HttpError(502, t().galleryUnreachable(`HTTP ${a.status}`));
}

/** Reads at most `max` bytes of a response. */
async function readAtMost(res: Response, max: number): Promise<string> {
  const length = Number(res.headers.get('content-length') ?? 0);
  if (length > max) throw new HttpError(502, t().templateTooLarge(Math.round(max / 1000)));
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new HttpError(502, t().templateTooLarge(Math.round(max / 1000)));
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The templates the gallery's index lists; entries that are not valid are left out. */
export function parseGalleryIndex(text: string): GalleryEntry[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HttpError(502, t().galleryBadIndex);
  }
  const o = (raw ?? {}) as { format?: unknown; templates?: unknown };
  if (o.format !== GALLERY_INDEX_FORMAT || !Array.isArray(o.templates)) throw new HttpError(502, t().galleryBadIndex);
  const out: GalleryEntry[] = [];
  const ids = new Set<string>();
  for (const item of o.templates.slice(0, INDEX_MAX_TEMPLATES)) {
    const e = (item ?? {}) as Record<string, unknown>;
    if (typeof e.id !== 'string' || !GALLERY_ID_RE.test(e.id) || ids.has(e.id)) continue;
    if (typeof e.name !== 'string' || !e.name.trim()) continue;
    const author = authorName(e.author);
    if (!author) continue;
    if (typeof e.publishedAt !== 'string' || Number.isNaN(Date.parse(e.publishedAt))) continue;
    if (!MODES.includes(e.mode as Mode) || !Array.isArray(e.agents)) continue;
    const agents = e.agents
      .slice(0, 32)
      .map((a) => (a ?? {}) as Record<string, unknown>)
      .filter((a) => typeof a.name === 'string' && typeof a.provider === 'string')
      .map((a) => ({ name: String(a.name).slice(0, 64), provider: a.provider as SharedTemplateAgent['provider'] }));
    ids.add(e.id);
    out.push({
      id: e.id,
      name: e.name.trim().slice(0, TEMPLATE_NAME_MAX),
      ...(typeof e.description === 'string' && e.description.trim()
        ? { description: e.description.trim().slice(0, TEMPLATE_DESCRIPTION_MAX) }
        : {}),
      author,
      ...(LANGS.includes(e.lang as Lang) ? { lang: e.lang as Lang } : {}),
      publishedAt: e.publishedAt,
      mode: e.mode as Mode,
      agents,
    });
  }
  return out;
}

/** Where a template stands in the gallery, from its answer; only the fields it should have. */
export function parseGalleryState(raw: unknown): GalleryState {
  const s = (raw ?? {}) as Record<string, unknown>;
  const note = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : undefined);
  const publishedAt = typeof s.publishedAt === 'string' && !Number.isNaN(Date.parse(s.publishedAt)) ? s.publishedAt : undefined;
  const rejected = note(s.rejected);
  const removed = note(s.removed);
  return {
    published: s.published === true,
    pending: s.pending === true,
    ...(publishedAt ? { publishedAt } : {}),
    ...(rejected ? { rejected } : {}),
    ...(removed ? { removed } : {}),
  };
}

export interface GalleryOptions {
  /** The gallery's website, ending in `/`. */
  url: string;
  /** Calls the gallery (fetch; a fake in tests). */
  fetch?: typeof fetch;
  now?: () => number;
}

/** A template sent to the gallery: its id there, and the key that lets this computer change it. */
export interface SentTemplate {
  id: string;
  key: string;
  state: GalleryState;
}

/** The template gallery, as Harness Relay reads it and sends templates to it. */
export class Gallery {
  readonly url: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private cached?: { at: number; templates: GalleryEntry[] };

  constructor(o: GalleryOptions) {
    this.url = o.url;
    this.fetchFn = o.fetch ?? ((...args) => fetch(...args));
    this.now = o.now ?? Date.now;
  }

  /**
   * One call to the gallery, at an address of its own: no redirects, a timeout, at most `max` bytes
   * back. `key` goes in the Authorization header (a template's key), never in the address.
   */
  private async call(url: string, o: { method?: string; body?: unknown; key?: string; max?: number } = {}): Promise<Answer> {
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: o.method ?? 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(o.key ? { authorization: `Bearer ${o.key}` } : {}),
        },
        ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
      });
    } catch (err) {
      const e = err as Error;
      throw new HttpError(502, t().galleryUnreachable(e.name === 'TimeoutError' ? t().timedOut : e.message));
    }
    const text = await readAtMost(res, o.max ?? ANSWER_MAX_BYTES);
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    return { status: res.status, body };
  }

  /** The gallery's templates, newest first; kept a few minutes, so opening the dialog again is quick. */
  async list(): Promise<TemplateGallery> {
    if (!this.cached || this.now() - this.cached.at > INDEX_TTL_MS) {
      const a = await this.call(galleryIndexUrl(this.url), { max: INDEX_MAX_BYTES });
      if (a.status !== 200) throw refusal(a);
      const templates = parseGalleryIndex(JSON.stringify(a.body ?? null));
      templates.sort((x, y) => Date.parse(y.publishedAt) - Date.parse(x.publishedAt));
      this.cached = { at: this.now(), templates };
    }
    return { url: this.url, templates: this.cached.templates };
  }

  /** A published template in the gallery, by its id. */
  async template(id: string, maxAgents?: number): Promise<SharedTemplate> {
    if (!GALLERY_ID_RE.test(id)) throw new HttpError(400, t().templateBadLink);
    const a = await this.call(galleryTemplateUrl(this.url, id), { max: SHARED_TEMPLATE_MAX_BYTES * 2 });
    if (a.status !== 200) throw refusal(a);
    const template = parseSharedTemplate(JSON.stringify(a.body ?? null), maxAgents);
    return { ...template, id };
  }

  /** A template to load, from a link into the gallery or a file's text, with where it came from. */
  async resolve(input: TemplateImportInput, maxAgents?: number, now = Date.now()): Promise<TemplatePreview> {
    const o = (input && typeof input === 'object' ? input : {}) as { url?: unknown; text?: unknown };
    if (typeof o.text === 'string') {
      const template = parseSharedTemplate(o.text, maxAgents);
      return { template, source: { kind: 'file', importedAt: now } };
    }
    const link = typeof o.url === 'string' ? o.url : '';
    const id = galleryIdOf(link, this.url);
    if (!id) throw new HttpError(400, t().templateBadLink);
    const template = await this.template(id, maxAgents);
    return {
      template,
      source: {
        kind: 'gallery',
        id,
        ...(template.author ? { author: template.author } : {}),
        url: galleryPageUrl(this.url, id),
        importedAt: now,
      },
    };
  }

  // A template's author: the gallery at `base` (where it was sent; the gallery's own unless it changed).

  /** Sends a new template; it waits for review. The answer's key is the only way to change it later. */
  async send(template: SharedTemplate, author: string): Promise<SentTemplate> {
    const a = await this.call(galleryIndexUrl(this.url), { method: 'POST', body: { author, template } });
    if (a.status !== 201) throw refusal(a);
    const b = (a.body ?? {}) as { id?: unknown; editKey?: unknown; state?: unknown };
    if (typeof b.id !== 'string' || !GALLERY_ID_RE.test(b.id) || typeof b.editKey !== 'string' || b.editKey.length < 20) {
      throw new HttpError(502, t().galleryUnreachable(t().galleryNoKey));
    }
    return { id: b.id, key: b.editKey, state: parseGalleryState(b.state) };
  }

  /** Sends an update of a template sent before; it waits for review, the published revision staying. */
  async update(base: string, id: string, key: string, template: SharedTemplate, author: string): Promise<GalleryState> {
    const a = await this.call(galleryTemplateUrl(base, id), { method: 'PUT', body: { author, template }, key });
    if (a.status !== 200) throw refusal(a);
    return parseGalleryState((a.body as { state?: unknown } | undefined)?.state);
  }

  /** Where a template sent before stands. */
  async state(base: string, id: string, key: string): Promise<GalleryState> {
    const a = await this.call(galleryStateUrl(base, id), { key });
    if (a.status !== 200) throw refusal(a);
    return parseGalleryState((a.body as { state?: unknown } | undefined)?.state);
  }

  /** Takes a template sent before out of the gallery; one the gallery no longer has counts as taken out. */
  async remove(base: string, id: string, key: string): Promise<void> {
    const a = await this.call(galleryTemplateUrl(base, id), { method: 'DELETE', key });
    if (a.status !== 200 && a.status !== 404) throw refusal(a);
  }
}
