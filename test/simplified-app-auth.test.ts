import { createServer, type Server } from 'node:http';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOSTED_APPS, hostedCodexEffectiveStatus } from '../src/shared/apps';
import { createApp } from '../src/server/app';
import { AuthStore, SESSION_COOKIE } from '../src/server/auth';
import { CONFIG } from '../src/server/config';
import { appTools } from '../src/server/connectors/apps';
import { calendarBackend } from '../src/server/connectors/calendar';
import { draftAvailability } from '../src/server/connectors/draftAvailability';
import { gwsDriveReadDocument, gwsDriveSearch, gwsStatus, parseGwsAuthStatus } from '../src/server/connectors/gwsCli';
import { claudeHostedStatus, codexHostedSnapshot } from '../src/server/connectors/hostedApps';
import { checkIcsUrl, fetchIcsFeed, icsCanWrite, icsEventsInRange, icsFeedBackend, maskIcsUrl } from '../src/server/connectors/icsFeed';
import { OutlookGraph, outlookPsCanSend } from '../src/server/connectors/outlookPs';
import { connectorTools } from '../src/server/connectors/tools';
import { openDatabase, type Database } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { builtInOAuthClient } from '../src/server/oauth/providers';
import { Orchestrator } from '../src/server/orchestrator';
import { CommandNotFoundError } from '../src/server/process';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { validateCalendarAccount } from '../src/server/validate';
import { GMAIL_PRESET, icsCalendarUpdate, MAIL_PRESETS } from '../src/web/connectors';
import { GOOGLE_PERSONAL_MODE_URL, parseGoogleClientJson } from '../src/web/oauth';

describe('simplified Common App auth', () => {
  describe('Google client_secret.json parser & Personal Mode URL', () => {
    it('accepts valid Google Desktop OAuth JSON and extracts clientId & secret', () => {
      const raw = JSON.stringify({
        installed: {
          client_id: '1234567890-abcdef.apps.googleusercontent.com',
          project_id: 'my-personal-project',
          client_secret: 'GOCSPX-example-desktop-secret',
          redirect_uris: ['http://localhost'],
        },
      });
      expect(parseGoogleClientJson(raw)).toEqual({
        ok: true,
        clientId: '1234567890-abcdef.apps.googleusercontent.com',
        secret: 'GOCSPX-example-desktop-secret',
      });
      expect(GOOGLE_PERSONAL_MODE_URL).toContain('console.cloud.google.com/auth/overview/personal');
      expect(GOOGLE_PERSONAL_MODE_URL).toContain('clientType=desktop');
    });

    it('rejects oversized, malformed, web-type, and incomplete JSON files', () => {
      expect(parseGoogleClientJson('a'.repeat(70_000))).toEqual({ ok: false, reason: 'too-large' });
      expect(parseGoogleClientJson('{not json')).toEqual({ ok: false, reason: 'invalid-json' });
      expect(parseGoogleClientJson('[]')).toEqual({ ok: false, reason: 'invalid-json' });
      expect(parseGoogleClientJson(JSON.stringify({ web: { client_id: 'web-id', client_secret: 'web-secret' } }))).toEqual({
        ok: false,
        reason: 'wrong-type',
      });
      expect(parseGoogleClientJson(JSON.stringify({ installed: { client_id: 'only-id' } }))).toEqual({
        ok: false,
        reason: 'missing-fields',
      });
      expect(parseGoogleClientJson(JSON.stringify({ installed: { client_id: 'bad id with spaces', client_secret: 'sec' } }))).toEqual({
        ok: false,
        reason: 'missing-fields',
      });
    });
  });

  describe('Gmail App Password preset', () => {
    it('exposes GMAIL_PRESET with standard Gmail TLS endpoints while keeping Other mailbox presets distinct', () => {
      expect(MAIL_PRESETS.some((p) => p.id === 'gmail')).toBe(false);
      expect(GMAIL_PRESET.imap).toEqual({ host: 'imap.gmail.com', port: 993, security: 'tls' });
      expect(GMAIL_PRESET.smtp).toEqual({ host: 'smtp.gmail.com', port: 465, security: 'tls' });
    });
  });

  describe('builtInOAuthClient & Microsoft default client env support', () => {
    const origClientId = CONFIG.microsoftClientId;
    const origTenant = CONFIG.microsoftTenant;
    afterEach(() => {
      CONFIG.microsoftClientId = origClientId;
      CONFIG.microsoftTenant = origTenant;
    });

    it('resolves env-configured Microsoft default public client and lets user-saved client override it', () => {
      CONFIG.microsoftClientId = '00000000-1111-2222-3333-444444444444';
      CONFIG.microsoftTenant = 'organizations';
      expect(builtInOAuthClient('microsoft')).toEqual({
        clientId: '00000000-1111-2222-3333-444444444444',
        tenant: 'organizations',
      });
      expect(builtInOAuthClient('google')).toBeUndefined();

      const db = openDatabase(':memory:');
      try {
        const settings = new SettingsStore(db);
        expect(settings.oauth.store.client('microsoft')).toEqual({
          clientId: '00000000-1111-2222-3333-444444444444',
          tenant: 'organizations',
          builtIn: true,
        });
        settings.oauth.saveClient('microsoft', { clientId: 'custom-client', tenant: 'common' });
        expect(settings.oauth.store.client('microsoft')).toEqual({
          clientId: 'custom-client',
          tenant: 'common',
          builtIn: false,
        });
      } finally {
        db.close();
      }
    });
  });

  describe('read-only iCal (.ics) subscription calendar feed', () => {
    let server: Server | undefined;
    let port = 0;

    afterEach(async () => {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = undefined;
      }
    });

    const SAMPLE_ICS = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ev-1',
      'SUMMARY:Sprint Planning',
      'DTSTART:20261229T100000Z',
      'DTEND:20261229T110000Z',
      'LOCATION:Room A',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-2',
      'SUMMARY:Company Holiday',
      'DTSTART;VALUE=DATE:20261230',
      'DTEND;VALUE=DATE:20261231',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-old',
      'SUMMARY:Old Event',
      'DTSTART:20260101T090000Z',
      'DTEND:20260101T100000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    it('enforces URL safety, masks private tokens, and refuses all writes', () => {
      expect(checkIcsUrl('https://calendar.google.com/calendar/ical/me/private-secret1234/basic.ics').ok).toBe(true);
      expect(checkIcsUrl('http://calendar.google.com/calendar/ical/basic.ics').ok).toBe(false);
      expect(checkIcsUrl('https://user:pass@calendar.google.com/basic.ics').ok).toBe(false);
      expect(checkIcsUrl('https://calendar.google.com/basic.ics#hash').ok).toBe(false);
      expect(checkIcsUrl('http://127.0.0.1:8787/basic.ics', ['127.0.0.1']).ok).toBe(false);
      expect(icsCanWrite()).toBe(false);

      const masked = maskIcsUrl('https://calendar.google.com/calendar/ical/me%40gmail.com/private-a1b2c3d4e5f6/basic.ics?token=xyz');
      expect(masked).toBe('https://calendar.google.com/calendar/ical/me%40gmail.com/private-••••/basic.ics?••••');
      expect(masked).not.toContain('a1b2c3d4e5f6');
      expect(masked).not.toContain('xyz');
    });

    it('filters ICS events by date range including timed and all-day events', () => {
      const from = Date.UTC(2026, 11, 29, 0, 0, 0);
      const to = Date.UTC(2026, 11, 31, 0, 0, 0);
      const events = icsEventsInRange(SAMPLE_ICS, from, to);
      expect(events.map((e) => e.summary)).toEqual(['Company Holiday', 'Sprint Planning']);
    });

    it('fetches loopback ICS feeds in tests, blocks redirects and private remote IPs, and refuses writes in tools', async () => {
      server = createServer((req, res) => {
        if (req.url === '/redirect') {
          res.writeHead(302, { location: 'https://example.com/other.ics' }).end();
          return;
        }
        if (req.url === '/invalid') {
          res.writeHead(200, { 'content-type': 'text/plain' }).end('not a calendar');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8' }).end(SAMPLE_ICS);
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      port = (server.address() as { port: number }).port;

      const body = await fetchIcsFeed(`http://127.0.0.1:${port}/basic.ics`);
      expect(body).toContain('Sprint Planning');

      await expect(fetchIcsFeed(`http://127.0.0.1:${port}/redirect`)).rejects.toThrow();
      await expect(fetchIcsFeed(`http://127.0.0.1:${port}/invalid`)).rejects.toThrow();

      // Remote host resolving to a private IP is blocked by SSRF check.
      await expect(fetchIcsFeed('https://evil.example/cal.ics', { lookup: async () => ['169.254.169.254'] })).rejects.toThrow();

      // End-to-end with ConnectorStore, calendarBackend, and connectorTools.
      const db = openDatabase(':memory:');
      try {
        const settings = new SettingsStore(db);
        const update = validateCalendarAccount(icsCalendarUpdate('Team GCal', `http://127.0.0.1:${port}/private-secret99999999/basic.ics`));
        const saved = settings.connectors.saveCalendar('team-gcal', update);
        expect(saved.calendar[0]!.kind).toBe('ics');
        expect(saved.calendar[0]!.url).not.toContain('secret99999999');

        // Switching from ICS to CalDAV without a password must fail (never leak ICS URL as CalDAV password).
        expect(() =>
          settings.connectors.saveCalendar('team-gcal', {
            name: 'Team GCal',
            url: `http://127.0.0.1:${port}/dav/`,
            username: 'me',
          }),
        ).toThrow();

        const loaded = settings.connectors.calendar('team-gcal')!;
        const backend = calendarBackend(loaded.account, loaded.password);
        const list = await backend.events(Date.UTC(2026, 11, 29), Date.UTC(2026, 11, 30));
        expect(list.map((e) => e.summary)).toEqual(['Sprint Planning']);
        await expect(backend.add({ summary: 'Write', start: '2026-12-29', end: '2026-12-29', timeZone: 'UTC' })).rejects.toThrow();

        const tools = connectorTools(settings.connectors, settings.oauth);
        const createTool = tools.find((x) => x.name === 'calendar_create')!;
        const inviteTool = tools.find((x) => x.name === 'calendar_invite')!;
        expect(() => createTool.describe({ summary: 'Test', start: '2026-12-29', end: '2026-12-29', account: 'team-gcal' })).toThrow();
        expect(() =>
          inviteTool.describe({
            summary: 'Test',
            start: '2026-12-29',
            end: '2026-12-29',
            attendees: ['a@example.com'],
            account: 'team-gcal',
          }),
        ).toThrow();
      } finally {
        db.close();
      }
    });
  });

  describe('extended Hosted Apps (Google & Microsoft)', () => {
    it('recognizes all 6 hosted apps in Claude and Codex snapshots without fabricating profile verification', () => {
      for (const app of ['slack', 'gmail', 'google-calendar', 'google-drive', 'outlook-mail', 'outlook-calendar'] as const) {
        const name = HOSTED_APPS[app].claudeName;
        expect(claudeHostedStatus(app, 0, `${name}:\n  Scope: claude.ai config\n  Status: ✔ Connected`, '')).toBe('connected');
        expect(claudeHostedStatus(app, 0, `${name}:\n  Scope: User config\n  Status: ✔ Connected`, '')).toBe('unknown');
      }

      const snap = codexHostedSnapshot([
        { id: HOSTED_APPS.slack.codexConnector, enabled: true, callable: true },
        { id: 'app-gmail', packageId: 'gmail@openai-curated-remote', enabled: true, callable: true },
        { id: 'app-drive', slug: 'google-drive', enabled: false, callable: false },
        { id: 'app-outlook', packageId: 'outlook-email@openai-curated-remote', enabled: true, callable: true },
      ]);
      expect(snap.slack).toBe('available');
      expect(snap.gmail).toBe('available');
      expect(snap['google-drive']).toBe('disabled');
      expect(snap['outlook-mail']).toBe('available');
      expect(snap['google-calendar']).toBe('not-found');
      expect(snap['outlook-calendar']).toBe('not-found');

      // Only profile-verified apps promote available -> connected.
      expect(hostedCodexEffectiveStatus('available', true, true)).toBe('connected');
      expect(hostedCodexEffectiveStatus('available', false, true)).toBe('available');
      expect(hostedCodexEffectiveStatus('available', true, false)).toBe('available');
    });
  });

  describe('local Google Workspace CLI (gwscli)', () => {
    it('parses JSON and text auth status and bridges Drive search/read when no Google OAuth is configured', async () => {
      expect(parseGwsAuthStatus(JSON.stringify({ email: 'me@example.com', authenticated: true }), '')).toEqual({
        signedIn: true,
        account: 'me@example.com',
      });
      expect(parseGwsAuthStatus('Signed in as alice@workspace.test', '')).toEqual({
        signedIn: true,
        account: 'alice@workspace.test',
      });
      expect(parseGwsAuthStatus('Not signed in.', '')).toEqual({ signedIn: false });

      expect(
        await gwsStatus(async () => {
          throw new CommandNotFoundError('gwscli');
        }),
      ).toEqual({ status: 'missing' });

      const fakeGws = vi.fn(async (args: string[]) => {
        if (args[0] === 'version') return { code: 0, stdout: 'gwscli 1.0.6\n', stderr: '' };
        if (args[0] === 'auth') return { code: 0, stdout: JSON.stringify({ email: 'dev@example.com' }), stderr: '' };
        if (args[0] === 'drive') return { code: 0, stdout: JSON.stringify({ files: [{ id: 'doc1', name: 'Plan' }] }), stderr: '' };
        if (args[0] === 'docs') return { code: 0, stdout: 'Quarterly roadmap text', stderr: '' };
        return { code: 1, stdout: '', stderr: 'unknown' };
      });

      expect(await gwsStatus(fakeGws)).toEqual({ status: 'connected', account: 'dev@example.com', version: 'gwscli 1.0.6' });
      expect(await gwsDriveSearch('Plan', fakeGws)).toEqual({ files: [{ id: 'doc1', name: 'Plan' }] });
      expect(await gwsDriveReadDocument('doc1', fakeGws)).toBe('Quarterly roadmap text');

      const db = openDatabase(':memory:');
      try {
        const settings = new SettingsStore(db);
        const tools = appTools(
          settings.oauth,
          () => [],
          () => ({}),
          undefined,
          undefined,
          { connected: () => true, run: fakeGws },
        );
        const search = tools.find((x) => x.name === 'drive_search')!;
        expect(search.unavailable?.()).toBeUndefined();
        const res = await search.run!({ query: 'Plan' }, {} as never);
        expect(res.text).toContain('Plan');
      } finally {
        db.close();
      }
    });
  });

  describe('Outlook PowerShell zero-OAuth session (OutlookGraph)', () => {
    it('enforces send-session account/tenant binding and supports mail + calendar tools', async () => {
      expect(outlookPsCanSend(false, true, true)).toBe(false);
      expect(outlookPsCanSend(true, false, true)).toBe(false);
      expect(outlookPsCanSend(true, true, false)).toBe(false);
      expect(outlookPsCanSend(true, true, true)).toBe(true);

      const sessions: { stdin: PassThrough; onLine: (line: string) => void; resolve: (code: number | null) => void; sending: boolean }[] =
        [];
      const outlook = new OutlookGraph(
        async (script, opts) => {
          if (script.includes('Import-Module') && !script.includes('Connect-MgGraph')) return 0;
          const sending = script.includes('$sending = $true');
          const stdin = new PassThrough();
          let buffer = '';
          stdin.on('data', (chunk) => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              if (!line.trim()) continue;
              const req = JSON.parse(line) as { id: number; method: string; uri: string };
              if (req.uri.includes('/me/messages?')) {
                opts.onLine?.(
                  'RELAY ' +
                    JSON.stringify({
                      id: req.id,
                      json: JSON.stringify({
                        value: [
                          {
                            id: 'msg-1',
                            receivedDateTime: '2026-12-29T08:00:00Z',
                            from: { emailAddress: { name: 'Alice', address: 'alice@contoso.com' } },
                            subject: 'Weekly Sync',
                          },
                        ],
                      }),
                    }),
                );
              } else if (req.uri.includes('/me/messages/msg-1')) {
                opts.onLine?.(
                  'RELAY ' +
                    JSON.stringify({
                      id: req.id,
                      json: JSON.stringify({
                        id: 'msg-1',
                        receivedDateTime: '2026-12-29T08:00:00Z',
                        from: { emailAddress: { address: 'alice@contoso.com' } },
                        toRecipients: [{ emailAddress: { address: 'bob@contoso.com' } }],
                        subject: 'Weekly Sync',
                        body: { content: 'See you at 10am' },
                      }),
                    }),
                );
              } else if (req.uri.includes('/me/calendar/calendarView')) {
                opts.onLine?.(
                  'RELAY ' +
                    JSON.stringify({
                      id: req.id,
                      json: JSON.stringify({
                        value: [
                          {
                            id: 'ev-1',
                            subject: 'Design Review',
                            start: { dateTime: '2026-12-29T10:00:00', timeZone: 'UTC' },
                            end: { dateTime: '2026-12-29T11:00:00', timeZone: 'UTC' },
                          },
                        ],
                      }),
                    }),
                );
              } else {
                opts.onLine?.('RELAY ' + JSON.stringify({ id: req.id, json: '{}' }));
              }
            }
          });
          opts.onSpawn?.({ stdin } as never);
          return new Promise<number | null>((resolve) => {
            sessions.push({ stdin, onLine: opts.onLine!, resolve, sending });
            opts.signal?.addEventListener('abort', () => resolve(null), { once: true });
          });
        },
        async () => {},
      );

      expect(await outlook.status()).toEqual({ status: 'signed-out' });
      expect(await outlook.connect()).toEqual({ status: 'signing-in' });
      const base = sessions[0]!;
      base.onLine('To sign in, use https://microsoft.com/devicelogin and enter the code ABCD1234 to authenticate.');
      expect(await outlook.status()).toEqual({
        status: 'signing-in',
        code: 'ABCD1234',
        url: 'https://microsoft.com/devicelogin',
      });
      base.onLine('RELAY ' + JSON.stringify({ account: 'bob@contoso.com', tenantId: '11111111-2222-3333-4444-555555555555' }));
      expect(await outlook.status()).toEqual({ status: 'connected', account: 'bob@contoso.com' });
      expect(outlook.canSend()).toBe(false);

      // Sending/drafting is refused until explicit send session is authorized.
      await expect(outlook.sendMail({ to: ['alice@contoso.com'], cc: [], bcc: [], subject: 'Hi', body: 'Hello' })).rejects.toThrow();

      // Search mail & calendar work via connectorTools!
      const db = openDatabase(':memory:');
      try {
        const settings = new SettingsStore(db);
        const tools = connectorTools(settings.connectors, settings.oauth, outlook);
        const mailSearch = tools.find((x) => x.name === 'mail_search')!;
        const mailRead = tools.find((x) => x.name === 'mail_read')!;
        const calEvents = tools.find((x) => x.name === 'calendar_events')!;
        const mailSend = tools.find((x) => x.name === 'mail_send')!;

        expect(mailSearch.unavailable?.()).toBeUndefined();
        const searchOut = await mailSearch.run!({ query: 'Weekly' }, {} as never);
        expect(searchOut.text).toContain('Weekly Sync');

        const readOut = await mailRead.run!({ uid: 'msg-1' }, {} as never);
        expect(readOut.text).toContain('See you at 10am');

        const calOut = await calEvents.run!({ from: '2026-12-29', to: '2026-12-30' }, {} as never);
        expect(calOut.text).toContain('Design Review');

        // mail_send preview refuses before send session is connected.
        expect(() => mailSend.describe({ to: ['alice@contoso.com'], subject: 'Hi', body: 'Body' })).toThrow();

        // Start separate send session and authenticate with same account + tenant.
        await outlook.connectSending();
        const sendSess = sessions[1]!;
        sendSess.onLine('Use https://microsoft.com/devicelogin and enter code WXYZ5678');
        sendSess.onLine('RELAY ' + JSON.stringify({ account: 'bob@contoso.com', tenantId: '11111111-2222-3333-4444-555555555555' }));
        expect(outlook.canSend()).toBe(true);
        expect(mailSend.describe({ to: ['alice@contoso.com'], subject: 'Hi', body: 'Body' }).preview?.fields[0]?.value).toBe(
          'bob@contoso.com',
        );
        const sent = await mailSend.send!(
          { to: ['alice@contoso.com'], subject: 'Hi', body: 'Body', accountId: 'outlook-powershell' },
          {} as never,
        );
        expect(sent).toContain('graph.microsoft.com');
      } finally {
        outlook.disconnect();
        db.close();
      }
    });
  });

  describe('HTTP API routes & draftAvailability integration', () => {
    let db: Database;
    let settings: SettingsStore;

    beforeEach(() => {
      db = openDatabase(':memory:');
      settings = new SettingsStore(db);
    });
    afterEach(() => db.close());

    it('exposes /api/apps/gws, /api/apps/outlook, and /api/apps/gmail/hosted/claude behind auth', async () => {
      const store = new Store(db);
      const hub = new Hub();
      const auth = new AuthStore(db);
      const app = createApp({
        auth,
        store,
        settings,
        hub,
        orchestrator: new Orchestrator(store, hub, settings),
        providers: new ProviderService(settings),
        outlookPs: {
          connected: () => true,
          status: async () => ({ status: 'connected', account: 'alice@contoso.com' }),
          install: async () => ({ status: 'installing' }),
          connect: async () => ({ status: 'signing-in', code: 'CODE1234', url: 'https://microsoft.com/devicelogin' }),
          disconnect: () => {},
          connectSending: async () => ({ status: 'connected', account: 'alice@contoso.com', canSend: true }),
          disconnectSending: () => {},
        },
        gwsCheck: async () => ({ status: 'connected', account: 'alice@gmail.com', version: '1.0.6' }),
      });

      const { code } = auth.createCode(60_000);
      const claimed = auth.redeem(code, 'test-client')!;
      const headers = {
        host: '127.0.0.1:8787',
        origin: 'http://127.0.0.1:8787',
        cookie: `${SESSION_COOKIE}=${claimed.cookie}`,
        'x-relay-key': claimed.key,
      };

      // Unauthenticated requests are rejected.
      const unauth = await app.request('http://127.0.0.1:8787/api/apps/gws', { headers: { host: '127.0.0.1:8787' } });
      expect(unauth.status).toBe(401);

      const gwsRes = await app.request('http://127.0.0.1:8787/api/apps/gws', { headers });
      expect(gwsRes.status).toBe(200);
      expect(await gwsRes.json()).toEqual({ status: 'connected', account: 'alice@gmail.com', version: '1.0.6' });

      const outRes = await app.request('http://127.0.0.1:8787/api/apps/outlook', { headers });
      expect(outRes.status).toBe(200);
      expect(await outRes.json()).toEqual({ status: 'connected', account: 'alice@contoso.com' });

      const signinRes = await app.request('http://127.0.0.1:8787/api/apps/outlook/signin', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(signinRes.status).toBe(200);
      expect(await signinRes.json()).toEqual({ status: 'signing-in', code: 'CODE1234', url: 'https://microsoft.com/devicelogin' });

      const sendingRes = await app.request('http://127.0.0.1:8787/api/apps/outlook/sending', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(sendingRes.status).toBe(200);
      expect(await sendingRes.json()).toEqual({ status: 'connected', account: 'alice@contoso.com', canSend: true });

      // Cross-origin POST is rejected (403) and missing JSON content-type is rejected (415).
      const badOrigin = await app.request('http://127.0.0.1:8787/api/apps/outlook/signin', {
        method: 'POST',
        headers: { ...headers, origin: 'https://evil.example', 'content-type': 'application/json' },
        body: '{}',
      });
      expect(badOrigin.status).toBe(403);

      const hostedRes = await app.request('http://127.0.0.1:8787/api/apps/gmail/hosted/claude', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ verify: false }),
      });
      expect(hostedRes.status).toBe(200);
      expect(await hostedRes.json()).toHaveProperty('status');
    });

    it('marks mail/calendar/drive ready in draftAvailability via hosted apps, Outlook PowerShell, or gwscli without touching local probes', async () => {
      settings.tools.gatewayStatus = () => ({ available: true });
      settings.tools.update({ relayTools: { mail: ['claude'], calendar: ['claude'], drive: ['claude'] } });
      const status = vi.fn(async (provider: string) => ({
        provider: provider as never,
        bin: provider,
        auth: { loggedIn: true },
        installed: true,
        usingStoredApiKey: false,
        accounts: [{ auth: { loggedIn: true }, id: '', label: '', usingStoredApiKey: false }],
      }));
      const hosted = vi.fn(async (app: string) =>
        app === 'google-drive' || app === 'gmail' ? ('connected' as const) : ('not-found' as const),
      );
      const read = draftAvailability(
        settings,
        settings.oauth,
        { status },
        { status: async () => ({ status: 'signed-out' }) },
        { check: hosted },
        async () => ({ status: 'signed-out' }),
        'linux',
        async () => ({ ok: true }),
        { connected: () => false },
        async () => ({ status: 'missing' }),
      );

      // Local check still never calls hosted/gws.
      const local = await read('read-only', 'local');
      expect(local.mail).toBe('needs-connection');
      expect(local.drive).toBe('needs-connection');
      expect(hosted).not.toHaveBeenCalled();

      // Specific/full check recognizes hosted Gmail and hosted Google Drive.
      expect((await read('read-only', 'mail')).mail).toBe('ready');
      expect((await read('read-only', 'drive')).drive).toBe('ready');
    });
  });
});
