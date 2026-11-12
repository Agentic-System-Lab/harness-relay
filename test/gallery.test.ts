import { describe, expect, it } from 'vitest';
import {
  GALLERY_INDEX_FORMAT,
  GALLERY_NOT_FOUND,
  SHARED_TEMPLATE_FORMAT,
  SHARED_TEMPLATE_MAX_BYTES,
  type SharedTemplate,
  type TeamPreset,
} from '../src/shared/types';
import { HttpError } from '../src/server/errors';
import {
  Gallery,
  authorName,
  galleryIdOf,
  galleryIndexUrl,
  galleryPageUrl,
  galleryStateUrl,
  galleryTemplateUrl,
  parseGalleryIndex,
  parseGalleryState,
  parseSharedTemplate,
  presetFromShared,
  sharedTemplateJson,
  toSharedTemplate,
} from '../src/server/gallery';
import { withLang } from '../src/server/i18n';

const BASE = 'https://gallery.example/';

const preset: TeamPreset = {
  id: 'user-1',
  name: 'Plan and build',
  description: 'For features',
  settings: { mode: 'relay', rounds: 1, maxHops: 6, permission: 'full' },
  agents: [
    { id: 'a', name: 'Architect', provider: 'claude', role: 'Plan it.', model: 'opus', account: 'work', tools: { memory: true } },
    { id: 'b', name: 'Builder', provider: 'codex', role: 'Build it.', effort: 'high' },
  ],
};

const shared = (o: Partial<SharedTemplate> = {}): SharedTemplate => ({ ...toSharedTemplate(preset, 'en'), ...o });
const text = (o: Record<string, unknown> = {}) => JSON.stringify({ ...shared(), ...o });

/** The message and status of the HttpError `fn` throws, in English. */
function refusal(fn: () => unknown): { status: number; message: string } {
  try {
    withLang('en', fn);
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, message: err.message };
    throw err;
  }
  throw new Error('nothing was thrown');
}

interface Asked {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  redirect?: RequestRedirect;
}

/** A fetch that answers with `answer(asked)` (status and JSON), recording every call. */
function fakeFetch(answer: (a: Asked) => { status: number; body?: unknown; raw?: string }) {
  const asked: Asked[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const a: Asked = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      redirect: init?.redirect,
    };
    asked.push(a);
    const r = answer(a);
    return new Response(r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body)), {
      status: r.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fn, asked };
}

const entry = (id: string, publishedAt: string, o: Record<string, unknown> = {}) => ({
  id,
  name: `Template ${id}`,
  author: 'Some One',
  publishedAt,
  mode: 'roundtable',
  agents: [{ name: 'A', provider: 'claude' }],
  ...o,
});
const index = (templates: unknown[]) => ({ format: GALLERY_INDEX_FORMAT, version: 1, templates });

describe('a template as it is shared', () => {
  it('keeps its members and how they take turns, nothing of this computer', () => {
    const t = toSharedTemplate(preset, 'zh-TW');
    expect(t).toEqual({
      format: SHARED_TEMPLATE_FORMAT,
      version: 1,
      name: 'Plan and build',
      description: 'For features',
      lang: 'zh-TW',
      settings: { mode: 'relay', rounds: 1, maxHops: 6 },
      agents: [
        { name: 'Architect', provider: 'claude', role: 'Plan it.', model: 'opus' },
        { name: 'Builder', provider: 'codex', role: 'Build it.', effort: 'high' },
      ],
    });
    // No account, tools, ids or permission anywhere in the file.
    expect(sharedTemplateJson(t)).not.toMatch(/account|tools|permission|"id"/);
  });

  it('reads back as it was written', () => {
    const t = toSharedTemplate(preset, 'en');
    expect(parseSharedTemplate(sharedTemplateJson(t))).toEqual(t);
  });

  it('keeps only the fields of the format', () => {
    const raw = JSON.parse(text()) as Record<string, unknown>;
    raw.extra = 'x';
    (raw.agents as Record<string, unknown>[])[0]!.account = 'work';
    (raw.agents as Record<string, unknown>[])[0]!.tools = { memory: true };
    (raw.agents as Record<string, unknown>[])[0]!.id = 'kept-not';
    (raw.settings as Record<string, unknown>).permission = 'full';
    expect(parseSharedTemplate(JSON.stringify(raw))).toEqual(shared());
  });

  it("keeps the gallery's id, author and date only when they are valid", () => {
    expect(parseSharedTemplate(text({ id: 'abcdefghijk2', author: '  Mei   Lin ', publishedAt: '2026-11-01T10:00:00Z' }))).toMatchObject({
      id: 'abcdefghijk2',
      author: 'Mei Lin',
      publishedAt: '2026-11-01T10:00:00Z',
    });
    const bad = parseSharedTemplate(text({ id: '../etc', author: 'a\u0007b', publishedAt: 'someday' }));
    expect(bad).not.toHaveProperty('id');
    expect(bad).not.toHaveProperty('author');
    expect(bad).not.toHaveProperty('publishedAt');
  });

  it('says what is wrong with a file that is not a template', () => {
    expect(refusal(() => parseSharedTemplate('not json')).message).toMatch(/not JSON/);
    expect(refusal(() => parseSharedTemplate('[]')).message).toMatch(/not a Harness Relay template/);
    expect(refusal(() => parseSharedTemplate(text({ format: 'other' }))).message).toMatch(/not a Harness Relay template/);
    expect(refusal(() => parseSharedTemplate(text({ version: 2 }))).message).toMatch(/newer Harness Relay/);
    expect(refusal(() => parseSharedTemplate(text({ version: '1' }))).message).toMatch(/"version"/);
    expect(refusal(() => parseSharedTemplate(text({ name: '  ' }))).message).toMatch(/"name"/);
    expect(refusal(() => parseSharedTemplate(text({ name: 'x'.repeat(101) }))).message).toMatch(/"name"/);
    expect(refusal(() => parseSharedTemplate(text({ settings: { mode: 'chaos' } }))).message).toMatch(/settings\.mode/);
    expect(refusal(() => parseSharedTemplate(text({ settings: { mode: 'roundtable', rounds: 9 } }))).message).toMatch(/settings\.rounds/);
    expect(refusal(() => parseSharedTemplate(text({ agents: [{ name: 'A', provider: 'claude', role: 5 }] }))).message).toMatch(
      /agents\[0\]\.role/,
    );
    expect(refusal(() => parseSharedTemplate(text({ agents: ['A'] }))).message).toMatch(/agents\[0\]/);
  });

  it('checks the members as a template the user saves', () => {
    const member = (name: string, provider = 'claude') => ({ name, provider, role: '' });
    expect(refusal(() => parseSharedTemplate(text({ agents: [] }))).status).toBe(400);
    expect(refusal(() => parseSharedTemplate(text({ agents: [member('has space')] }))).message).toMatch(/has space/);
    expect(refusal(() => parseSharedTemplate(text({ agents: [member('A'), member('a')] }))).status).toBe(400);
    expect(refusal(() => parseSharedTemplate(text({ agents: [member('A', 'someone-elses-cli')] }))).message).toMatch(/A/);
    // The team limit given (RELAY_MAX_TEAM_AGENTS).
    expect(refusal(() => parseSharedTemplate(text({ agents: [member('A'), member('B'), member('C')] }), 2)).status).toBe(400);
    expect(parseSharedTemplate(text({ settings: { mode: 'parallel' } })).settings).toEqual({ mode: 'parallel', rounds: 1, maxHops: 8 });
  });

  it('is counted as the gallery counts it: compact, so an indented file of one near the limit still loads', () => {
    const near = shared({
      description: 'x'.repeat(1900),
      agents: Array.from({ length: 8 }, (_, i) => ({ name: `M${i}`, provider: 'claude' as const, role: 'y'.repeat(7000) })),
    });
    expect(Buffer.byteLength(JSON.stringify(near))).toBeLessThan(SHARED_TEMPLATE_MAX_BYTES);
    expect(parseSharedTemplate(sharedTemplateJson(near), 8).agents).toHaveLength(8);
    const over = { ...near, agents: near.agents.map((a) => ({ ...a, role: 'y'.repeat(8000) })) };
    expect(refusal(() => parseSharedTemplate(JSON.stringify(over), 8)).message).toMatch(/too large/);
    expect(refusal(() => parseSharedTemplate('x'.repeat(SHARED_TEMPLATE_MAX_BYTES * 2 + 1))).message).toMatch(/too large/);
  });

  it("becomes a template of the user's: read-only, with where it came from", () => {
    const source = {
      kind: 'gallery' as const,
      id: 'abcdefghijk2',
      author: 'Mei',
      url: galleryPageUrl(BASE, 'abcdefghijk2'),
      importedAt: 1,
    };
    expect(presetFromShared(shared(), source, 'user-x')).toEqual({
      id: 'user-x',
      name: 'Plan and build',
      description: 'For features',
      settings: { mode: 'relay', rounds: 1, maxHops: 6, permission: 'read-only' },
      agents: [
        { id: 'm1', name: 'Architect', provider: 'claude', role: 'Plan it.', model: 'opus' },
        { id: 'm2', name: 'Builder', provider: 'codex', role: 'Build it.', effort: 'high' },
      ],
      source,
    });
  });
});

describe("an author's name", () => {
  it('is one line of 1 to 40 characters, spaces (line breaks too) collapsed', () => {
    expect(authorName('  Mei   Lin ')).toBe('Mei Lin');
    expect(authorName('Mei\nLin')).toBe('Mei Lin');
    expect(authorName('林小美')).toBe('林小美');
    expect(authorName('x'.repeat(40))).toBe('x'.repeat(40));
    for (const bad of ['', '   ', 'x'.repeat(41), 'a\u200bb', 'a\u0007b', '\u202eevil', 5, undefined])
      expect(authorName(bad)).toBeUndefined();
  });
});

describe("the gallery's addresses", () => {
  it('has an index, each template, its state and its page', () => {
    expect(galleryIndexUrl(BASE)).toBe(`${BASE}api/templates`);
    expect(galleryTemplateUrl(BASE, 'a-1')).toBe(`${BASE}api/templates/a-1`);
    expect(galleryStateUrl(BASE, 'a-1')).toBe(`${BASE}api/templates/a-1/state`);
    expect(galleryPageUrl(BASE, 'a-1')).toBe(`${BASE}t/?id=a-1`);
    expect(galleryIndexUrl('https://example.org/gallery/')).toBe('https://example.org/gallery/api/templates');
  });

  it('reads the id from a link into the gallery', () => {
    expect(galleryIdOf(`${BASE}t/?id=abcdefghijk2`, BASE)).toBe('abcdefghijk2');
    expect(galleryIdOf(`${BASE}zh-TW/t/?id=abcdefghijk2#members`, BASE)).toBe('abcdefghijk2');
    expect(galleryIdOf(`${BASE}api/templates/abcdefghijk2`, BASE)).toBe('abcdefghijk2');
    expect(galleryIdOf('  abcdefghijk2 ', BASE)).toBe('abcdefghijk2');
  });

  it('takes no link from anywhere else, nor any id that is not one', () => {
    expect(galleryIdOf('https://evil.example/t/?id=abcdefghijk2', BASE)).toBeUndefined();
    expect(galleryIdOf('http://gallery.example/t/?id=x-1', BASE)).toBeUndefined();
    expect(galleryIdOf('https://example.org/other/t/?id=x-1', 'https://example.org/gallery/')).toBeUndefined();
    expect(galleryIdOf(`${BASE}t/?id=../../secret`, BASE)).toBeUndefined();
    expect(galleryIdOf(`${BASE}t/?id=Upper`, BASE)).toBeUndefined();
    expect(galleryIdOf('not a link', BASE)).toBeUndefined();
  });
});

describe("the gallery's index and states", () => {
  it('lists the valid templates and leaves the rest out', () => {
    const list = parseGalleryIndex(
      JSON.stringify(
        index([
          entry('a-1', '2026-11-01T00:00:00Z', { lang: 'en', description: ' For things ', author: ' Mei  Lin ' }),
          entry('a-1', '2026-11-02T00:00:00Z'), // the same id again
          entry('BAD', '2026-11-01T00:00:00Z'),
          entry('b-1', 'whenever'),
          entry('c-1', '2026-11-01T00:00:00Z', { mode: 'chaos' }),
          entry('d-1', '2026-11-01T00:00:00Z', { author: 'zero\u200bwidth' }),
          null,
        ]),
      ),
    );
    expect(list).toEqual([
      {
        id: 'a-1',
        name: 'Template a-1',
        description: 'For things',
        author: 'Mei Lin',
        lang: 'en',
        publishedAt: '2026-11-01T00:00:00Z',
        mode: 'roundtable',
        agents: [{ name: 'A', provider: 'claude' }],
      },
    ]);
  });

  it('is refused when it is not the index', () => {
    expect(() => parseGalleryIndex('{}')).toThrow(HttpError);
    expect(() => parseGalleryIndex('nope')).toThrow(HttpError);
  });

  it("keeps only a state's fields", () => {
    expect(
      parseGalleryState({ published: true, pending: 'yes', publishedAt: '2026-11-01T00:00:00Z', rejected: '  ', removed: 5, extra: 1 }),
    ).toEqual({
      published: true,
      pending: false,
      publishedAt: '2026-11-01T00:00:00Z',
    });
    expect(parseGalleryState({ published: false, pending: false, rejected: ' Empty roles. ' })).toEqual({
      published: false,
      pending: false,
      rejected: 'Empty roles.',
    });
    expect(parseGalleryState(undefined)).toEqual({ published: false, pending: false });
  });
});

describe('reading the gallery', () => {
  it('lists its templates, newest first, and keeps them a few minutes', async () => {
    let now = 0;
    const { fn, asked } = fakeFetch(() => ({
      status: 200,
      body: index([entry('old-1', '2026-01-01T00:00:00Z'), entry('new-1', '2026-11-01T00:00:00Z')]),
    }));
    const gallery = new Gallery({ url: BASE, fetch: fn, now: () => now });
    expect((await gallery.list()).templates.map((e) => e.id)).toEqual(['new-1', 'old-1']);
    expect((await gallery.list()).url).toBe(BASE);
    expect(asked.map((a) => a.url)).toEqual([`${BASE}api/templates`]);
    // Never following a redirect away from the gallery.
    expect(asked[0]!.redirect).toBe('error');
    now += 6 * 60_000;
    await gallery.list();
    expect(asked).toHaveLength(2);
  });

  it("reads a template from the gallery's own address only", async () => {
    const id = 'abcdefghijk2';
    const { fn, asked } = fakeFetch((a) =>
      a.url === `${BASE}api/templates/${id}`
        ? { status: 200, body: { ...shared(), id: 'other-1', author: 'Mei' } }
        : { status: 404, body: { error: 'not-found' } },
    );
    const gallery = new Gallery({ url: BASE, fetch: fn });
    const read = await gallery.resolve({ url: `${BASE}t/?id=${id}` }, undefined, 5);
    // Its id is the one it is at, whatever the answer says.
    expect(read.template).toMatchObject({ id, author: 'Mei', name: 'Plan and build' });
    expect(read.source).toEqual({ kind: 'gallery', id, author: 'Mei', url: `${BASE}t/?id=${id}`, importedAt: 5 });
    expect(asked.map((a) => a.url)).toEqual([`${BASE}api/templates/${id}`]);

    await expect(withLang('en', () => gallery.resolve({ url: 'https://evil.example/t/?id=abcdefghijk2' }))).rejects.toThrow(
      /not a link to a template/,
    );
    expect(asked).toHaveLength(1);
  });

  it('reads a template file without the gallery', async () => {
    const { fn, asked } = fakeFetch(() => ({ status: 500 }));
    const gallery = new Gallery({ url: BASE, fetch: fn });
    expect(await gallery.resolve({ text: text() }, undefined, 7)).toEqual({ template: shared(), source: { kind: 'file', importedAt: 7 } });
    expect(asked).toHaveLength(0);
  });

  it('says when the gallery has no such template, or cannot be reached', async () => {
    const gallery = new Gallery({
      url: BASE,
      fetch: fakeFetch((a) => (a.url.endsWith('/api/templates') ? { status: 500 } : { status: 404, body: { error: 'not-found' } })).fn,
    });
    await expect(gallery.template('gone-1')).rejects.toMatchObject({ status: 404, code: GALLERY_NOT_FOUND });
    await expect(withLang('en', () => gallery.list())).rejects.toThrow(/HTTP 500/);
    const offline = new Gallery({ url: BASE, fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch });
    await expect(withLang('en', () => offline.list())).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/fetch failed/),
    });
  });

  it('stops reading an answer larger than one can be', async () => {
    const gallery = new Gallery({
      url: BASE,
      fetch: fakeFetch(() => ({ status: 200, raw: 'x'.repeat(SHARED_TEMPLATE_MAX_BYTES * 2 + 1) })).fn,
    });
    await expect(withLang('en', () => gallery.template('big-1'))).rejects.toThrow(/too large/);
  });
});

describe('sending a template to the gallery', () => {
  const KEY = 'k'.repeat(43);

  /** A gallery that takes everything, as the real one answers (the gallery repository's src/api.mjs). */
  function takingGallery() {
    return fakeFetch((a) => {
      if (a.method === 'POST')
        return { status: 201, body: { id: 'abcdefghijk2', editKey: KEY, state: { published: false, pending: true } } };
      if (a.method === 'PUT')
        return {
          status: 200,
          body: { id: 'abcdefghijk2', state: { published: true, pending: true, publishedAt: '2026-11-01T00:00:00Z' } },
        };
      if (a.method === 'DELETE') return { status: 200, body: { ok: true } };
      return { status: 200, body: { id: 'abcdefghijk2', state: { published: false, pending: false, rejected: 'Empty roles.' } } };
    });
  }

  it('sends it with its author, as JSON, and gets its id and key', async () => {
    const { fn, asked } = takingGallery();
    const gallery = new Gallery({ url: BASE, fetch: fn });
    expect(await gallery.send(shared(), 'Mei')).toEqual({ id: 'abcdefghijk2', key: KEY, state: { published: false, pending: true } });
    expect(asked[0]).toMatchObject({
      url: `${BASE}api/templates`,
      method: 'POST',
      body: { author: 'Mei', template: shared() },
      redirect: 'error',
    });
    expect(asked[0]!.headers['content-type']).toBe('application/json');
    expect(asked[0]!.headers.authorization).toBeUndefined();
  });

  it('updates it, asks where it stands and takes it down with its key, in the header only', async () => {
    const { fn, asked } = takingGallery();
    const gallery = new Gallery({ url: BASE, fetch: fn });
    const where = 'https://old-gallery.example/';
    expect(await gallery.update(where, 'abcdefghijk2', KEY, shared(), 'Mei')).toEqual({
      published: true,
      pending: true,
      publishedAt: '2026-11-01T00:00:00Z',
    });
    expect(await gallery.state(where, 'abcdefghijk2', KEY)).toEqual({ published: false, pending: false, rejected: 'Empty roles.' });
    await gallery.remove(where, 'abcdefghijk2', KEY);
    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual([
      `PUT ${where}api/templates/abcdefghijk2`,
      `GET ${where}api/templates/abcdefghijk2/state`,
      `DELETE ${where}api/templates/abcdefghijk2`,
    ]);
    for (const a of asked) {
      expect(a.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(a.url).not.toContain(KEY);
    }
  });

  it("puts the gallery's refusals in the user's words", async () => {
    const answering = (status: number, body?: unknown) => new Gallery({ url: BASE, fetch: fakeFetch(() => ({ status, body })).fn });
    const send = (g: Gallery) => withLang('en', () => g.send(shared(), 'Mei'));
    await expect(
      send(answering(400, { error: 'invalid', message: 'A template in the gallery has at most 8 members.' })),
    ).rejects.toMatchObject({
      status: 400,
      message: 'The template gallery did not take this template: A template in the gallery has at most 8 members.',
    });
    await expect(send(answering(429, { error: 'rate-limited' }))).rejects.toMatchObject({
      status: 429,
      message: expect.stringMatching(/Try again in an hour/),
    });
    await expect(send(answering(503, { error: 'queue-full' }))).rejects.toMatchObject({
      status: 503,
      message: expect.stringMatching(/waiting for review/),
    });
    await expect(send(answering(500))).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/HTTP 500/) });
    // An answer without a key is not taken.
    await expect(send(answering(201, { id: 'abcdefghijk2' }))).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/did not answer with the template's key/),
    });
    // A key the gallery refuses.
    await expect(withLang('en', () => answering(401, { error: 'unauthorized' }).state(BASE, 'abcdefghijk2', KEY))).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/does not take this computer's key/),
    });
  });

  it('counts one the gallery no longer has as taken down', async () => {
    await new Gallery({ url: BASE, fetch: fakeFetch(() => ({ status: 404, body: { error: 'not-found' } })).fn }).remove(
      BASE,
      'abcdefghijk2',
      KEY,
    );
    await expect(
      new Gallery({ url: BASE, fetch: fakeFetch(() => ({ status: 500 })).fn }).remove(BASE, 'abcdefghijk2', KEY),
    ).rejects.toMatchObject({ status: 502 });
  });
});
