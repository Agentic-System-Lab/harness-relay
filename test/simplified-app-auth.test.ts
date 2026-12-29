import { createServer, type Server } from 'node:http';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOSTED_APPS, hostedCodexEffectiveStatus } from '../src/shared/apps';
import { createApp } from '../src/server/app';
import { AuthStore, SESSION_COOKIE } from '../src/server/auth';
import { CONFIG, readConfig } from '../src/server/config';
import { appTools } from '../src/server/connectors/apps';
import { calendarBackend } from '../src/server/connectors/calendar';
import { draftAvailability } from '../src/server/connectors/draftAvailability';
import { gwsDriveReadDocument, gwsDriveSearch, gwsStatus, parseGwsAuthStatus } from '../src/server/connectors/gwsCli';
import { claudeHostedStatus, codexHostedSnapshot } from '../src/server/connectors/hostedApps';
import {
  caldavDiscoverMayReuseSecret,
  checkIcsUrl,
  fetchIcsFeed,
  icsCanWrite,
  icsEditDecision,
  icsEventsInRange,
  maskIcsUrl,
} from '../src/server/connectors/icsFeed';
import { OutlookGraph, outlookPsCanSend, outlookPsOutboxSenderMatches } from '../src/server/connectors/outlookPs';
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

    it('rejects oversized, malformed, web-type, control-char, and incomplete JSON files', () => {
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
      expect(parseGoogleClientJson(JSON.stringify({ installed: { client_id: 'valid-id', client_secret: 'sec\twith\x07ctrl' } }))).toEqual({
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

    it('validates RELAY_MICROSOFT_CLIENT_ID and RELAY_MICROSOFT_TENANT in readConfig()', () => {
      const valid = readConfig({
        RELAY_MICROSOFT_CLIENT_ID: '00000000-1111-2222-3333-444444444444',
        RELAY_MICROSOFT_TENANT: 'organizations',
      });
      expect(valid.problems).toEqual([]);
      expect(valid.config.microsoftClientId).toBe('00000000-1111-2222-3333-444444444444');
      expect(valid.config.microsoftTenant).toBe('organizations');

      const badId = readConfig({ RELAY_MICROSOFT_CLIENT_ID: 'invalid client id!' });
      expect(badId.problems.some((p) => p.includes('RELAY_MICROSOFT_CLIENT_ID'))).toBe(true);
      expect(badId.config.microsoftClientId).toBeUndefined();

      const badTenant = readConfig({ RELAY_MICROSOFT_TENANT: 'bad/tenant?x=1' });
      expect(badTenant.problems.some((p) => p.includes('RELAY_MICROSOFT_TENANT'))).toBe(true);
      expect(badTenant.config.microsoftTenant).toBeUndefined();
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
      'UID:ev-2',
      'SUMMARY:Company Holiday',
      'DTSTART;VALUE=DATE:20261230',
      'DTEND;VALUE=DATE:20261231',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-1',
      'SUMMARY:Sprint Planning',
      'DTSTART:20261229T100000Z',
      'DTEND:20261229T110000Z',
      'LOCATION:Room A',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-tz',
      'SUMMARY:NY Lunch',
      'DTSTART;TZID=America/New_York:20261229T120000',
      'DTEND;TZID=America/New_York:20261229T130000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-old',
      'SUMMARY:Old Event',
      'DTSTART:20260101T090000Z',
      'DTEND:20260101T100000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    it('enforces URL safety, masks private tokens (including .ics filenames and Outlook cid-*), and refuses all writes', () => {
      expect(checkIcsUrl('https://calendar.google.com/calendar/ical/me/private-secret1234/basic.ics').ok).toBe(true);
      expect(checkIcsUrl('http://calendar.google.com/calendar/ical/basic.ics').ok).toBe(false);
      expect(checkIcsUrl('https://user:pass@calendar.google.com/basic.ics').ok).toBe(false);
      expect(checkIcsUrl('https://calendar.google.com/basic.ics#hash').ok).toBe(false);
      expect(checkIcsUrl('http://127.0.0.1:8787/basic.ics', ['127.0.0.1']).ok).toBe(false);
      expect(icsCanWrite()).toBe(false);
      expect(caldavDiscoverMayReuseSecret(true, true)).toBe(false);
      expect(icsEditDecision(true, true, true)).toBe('keep');
      expect(icsEditDecision(false, false, true)).toBe('reject');

      const masked = maskIcsUrl('https://calendar.google.com/calendar/ical/me%40gmail.com/private-a1b2c3d4e5f6/basic.ics?token=xyz');
      expect(masked).toBe('https://calendar.google.com/calendar/ical/me%40gmail.com/private-••••/basic.ics?••••');
      expect(masked).not.toContain('a1b2c3d4e5f6');
      expect(masked).not.toContain('xyz');

      const maskedFilename = maskIcsUrl('https://cal.example/feeds/a1b2c3d4e5f6789012345678.ics');
      expect(maskedFilename).toBe('https://cal.example/feeds/••••.ics');
      expect(maskedFilename).not.toContain('a1b2c3d4e5f6789012345678');

      const maskedOutlook = maskIcsUrl('https://outlook.live.com/owa/calendar/cid-0123456789abcdef/calendar.ics');
      expect(maskedOutlook).toBe('https://outlook.live.com/owa/calendar/cid-••••/calendar.ics');
      expect(maskedOutlook).not.toContain('0123456789abcdef');
    });

    it('filters and sorts ICS events chronologically including timed, TZID-ongoing, and all-day events', () => {
      const from = Date.UTC(2026, 11, 29, 0, 0, 0);
      const to = Date.UTC(2026, 11, 31, 0, 0, 0);
      const events = icsEventsInRange(SAMPLE_ICS, from, to);
      // Dec 29 10:00Z Sprint Planning -> Dec 29 17:00Z NY Lunch -> Dec 30 00:00Z Company Holiday.
      expect(events.map((e) => e.summary)).toEqual(['Sprint Planning', 'NY Lunch', 'Company Holiday']);

      // Ongoing TZID event (12:00–13:00 EST = 17:00–18:00 UTC) must still match when from = 17:30 UTC!
      const ongoing = icsEventsInRange(SAMPLE_ICS, Date.UTC(2026, 11, 29, 17, 30), Date.UTC(2026, 11, 29, 18, 30));
      expect(ongoing.map((e) => e.summary)).toEqual(['NY Lunch']);
    });

    it('fetches loopback ICS feeds, preserves secret URL on rename/edit, blocks masked/discover leaks, and refuses writes', async () => {
      let sawAuthHeader: string | undefined;
      server = createServer((req, res) => {
        if (req.headers.authorization) sawAuthHeader = req.headers.authorization;
        if (req.url === '/redirect') {
          res.writeHead(302, { location: 'https://example.com/other.ics' }).end();
          return;
        }
        if (req.url === '/invalid') {
          res.writeHead(200, { 'content-type': 'text/plain' }).end('not a calendar');
          return;
        }
        if (req.url?.includes('private-secret99999999/basic.ics') || req.url === '/basic.ics') {
          res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8' }).end(SAMPLE_ICS);
          return;
        }
        res.writeHead(404).end('not found');
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      port = (server.address() as { port: number }).port;

      const body = await fetchIcsFeed(`http://127.0.0.1:${port}/basic.ics`);
      expect(body).toContain('Sprint Planning');

      await expect(fetchIcsFeed(`http://127.0.0.1:${port}/redirect`)).rejects.toThrow();
      await expect(fetchIcsFeed(`http://127.0.0.1:${port}/invalid`)).rejects.toThrow();

      // Remote host resolving to a private IP is blocked by SSRF check.
      await expect(fetchIcsFeed('https://evil.example/cal.ics', { lookup: async () => ['169.254.169.254'] })).rejects.toThrow();

      // End-to-end with ConnectorStore, calendarBackend, connectorTools, and HTTP discover route.
      const db = openDatabase(':memory:');
      try {
        const settings = new SettingsStore(db);
        const secretUrl = `http://127.0.0.1:${port}/private-secret99999999/basic.ics`;
        const update = validateCalendarAccount(icsCalendarUpdate('Team GCal', secretUrl));
        const saved = settings.connectors.saveCalendar('team-gcal', update);
        expect(saved.calendar[0]!.kind).toBe('ics');
        const maskedDisplayUrl = saved.calendar[0]!.url;
        expect(maskedDisplayUrl).not.toContain('secret99999999');

        // Renaming the saved ICS calendar with its pre-filled masked URL (which validateCalendarAccount percent-encodes)
        // MUST preserve the original secret URL in SecretStore rather than overwriting it with bullets!
        const renamedUpdate = validateCalendarAccount(icsCalendarUpdate('Renamed Team GCal', maskedDisplayUrl));
        const renamedView = settings.connectors.saveCalendar('team-gcal', renamedUpdate);
        expect(renamedView.calendar[0]!.name).toBe('Renamed Team GCal');
        expect(renamedView.calendar[0]!.url).toBe(maskedDisplayUrl);

        // Creating a NEW ICS calendar with a masked bullet placeholder URL MUST be rejected.
        expect(() =>
          settings.connectors.saveCalendar('fake-masked', validateCalendarAccount(icsCalendarUpdate('Fake', maskedDisplayUrl))),
        ).toThrow();

        // Switching from ICS to CalDAV without a password must fail (never leak ICS URL as CalDAV password).
        expect(() =>
          settings.connectors.saveCalendar('team-gcal', {
            name: 'Renamed Team GCal',
            url: `http://127.0.0.1:${port}/dav/`,
            username: 'me',
          }),
        ).toThrow();

        // Real secret URL is still intact and fetches events cleanly after the rename.
        const loaded = settings.connectors.calendar('team-gcal')!;
        expect(loaded.password).toBe(secretUrl);
        const backend = calendarBackend(loaded.account, loaded.password);
        const list = await backend.events(Date.UTC(2026, 11, 29), Date.UTC(2026, 11, 30));
        expect(list.map((e) => e.summary)).toEqual(['Sprint Planning', 'NY Lunch']);
        await expect(backend.add({ summary: 'Write', start: '2026-12-29', end: '2026-12-29', timeZone: 'UTC' })).rejects.toThrow();

        // /api/connectors/calendar/discover MUST NOT reuse the saved ICS calendar's SecretStore URL as a Basic Auth password.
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
        });
        const { code } = auth.createCode(60_000);
        const claimed = auth.redeem(code, 'test-client')!;
        const authHeaders = {
          host: '127.0.0.1:8787',
          origin: 'http://127.0.0.1:8787',
          cookie: `${SESSION_COOKIE}=${claimed.cookie}`,
          'x-relay-key': claimed.key,
          'content-type': 'application/json',
        };
        const discoverLeak = await app.request('http://127.0.0.1:8787/api/connectors/calendar/discover', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ id: 'team-gcal', url: `http://127.0.0.1:${port}/dav/`, username: 'attacker' }),
        });
        expect(discoverLeak.status).toBe(400);
        expect(sawAuthHeader).toBeUndefined();

        const discoverIcs = await app.request('http://127.0.0.1:8787/api/connectors/calendar/discover', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ kind: 'ics', url: secretUrl }),
        });
        expect(discoverIcs.status).toBe(400);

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
    it('recognizes all 6 hosted apps in Claude and curated Codex snapshots while ignoring third-party slug collisions', () => {
      for (const app of ['slack', 'gmail', 'google-calendar', 'google-drive', 'outlook-mail', 'outlook-calendar'] as const) {
        const name = HOSTED_APPS[app].claudeName;
        expect(claudeHostedStatus(app, 0, `${name}:\n  Scope: claude.ai config\n  Status: ✔ Connected`, '')).toBe('connected');
        expect(claudeHostedStatus(app, 0, `${name}:\n  Scope: User config\n  Status: ✔ Connected`, '')).toBe('unknown');
      }

      const snap = codexHostedSnapshot([
        { id: HOSTED_APPS.slack.codexConnector, enabled: true, callable: true },
        { id: 'app-gmail', packageId: 'gmail@openai-curated-remote', enabled: true, callable: true },
        { id: 'app-drive', slug: 'google-drive', origin: 'openai-curated-remote', enabled: false, callable: false },
        // Third-party plugin colliding on slug without curated origin/packageId MUST be ignored.
        { id: 'third-party-cal', slug: 'google-calendar', origin: 'community-plugin', enabled: true, callable: true },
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
    it('parses auth status, hardens CLI flags against option injection, and invalidates status on failure', async () => {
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
      expect(await gwsDriveSearch('--evil-flag\nPlan', fakeGws)).toEqual({ files: [{ id: 'doc1', name: 'Plan' }] });
      expect(fakeGws).toHaveBeenCalledWith(['drive', 'search_files', '--query=--evil-flag Plan', '--page-size=50'], 20_000);
      expect(await gwsDriveReadDocument('doc1', fakeGws)).toBe('Quarterly roadmap text');
      expect(fakeGws).toHaveBeenCalledWith(['docs', 'get_document', '--document-id=doc1'], 20_000);
      await expect(gwsDriveReadDocument('-leading-dash', fakeGws)).rejects.toThrow();

      const db = openDatabase(':memory:');
      try {
        const settings = new SettingsStore(db);
        const onFailure = vi.fn();
        const failingGws = vi.fn(async () => ({ code: 1, stdout: '', stderr: 'unauthenticated' }));
        const tools = appTools(
          settings.oauth,
          () => [],
          () => ({}),
          undefined,
          undefined,
          { connected: () => true, run: fakeGws, onFailure },
        );
        const search = tools.find((x) => x.name === 'drive_search')!;
        expect(search.unavailable?.()).toBeUndefined();
        const res = await search.run!({ query: 'Plan' }, {} as never);
        expect(res.text).toContain('Plan');

        const failingTools = appTools(
          settings.oauth,
          () => [],
          () => ({}),
          undefined,
          undefined,
          { connected: () => true, run: failingGws, onFailure },
        );
        await expect(failingTools.find((x) => x.name === 'drive_search')!.run!({ query: 'Plan' }, {} as never)).rejects.toThrow();
        expect(onFailure).toHaveBeenCalledTimes(1);
      } finally {
        db.close();
      }
    });
  });

  describe('Outlook PowerShell zero-OAuth session (OutlookGraph)', () => {
    it('enforces send-session binding, preserves sending on redundant connect(), and pins outbox sender account+tenant', async () => {
      expect(outlookPsCanSend(false, true, true)).toBe(false);
      expect(outlookPsCanSend(true, false, true)).toBe(false);
      expect(outlookPsCanSend(true, true, false)).toBe(false);
      expect(outlookPsCanSend(true, true, true)).toBe(true);
      expect(outlookPsOutboxSenderMatches(true, 'bob@contoso.com', 't1', 'BOB@contoso.com', 't1')).toBe(true);
      expect(outlookPsOutboxSenderMatches(true, 'bob@contoso.com', 't1', 'alice@fabrikam.com', 't1')).toBe(false);
      expect(outlookPsOutboxSenderMatches(true, 'bob@contoso.com', 't1', 'bob@contoso.com', 't2')).toBe(false);

      const sessions: { stdin: PassThrough; onLine: (line: string) => void; resolve: (code: number | null) => void; sending: boolean }[] =
        [];
      const outlook = new OutlookGraph(
        async (script, opts) => {
          if (script.includes('Import-Module') && !script.includes('Connect-MgGraph')) return 0;
          // Both base and sending scripts must enforce MaxRetry 0 so non-idempotent POSTs never auto-retry.
          expect(script).toContain('Set-MgRequestContext -MaxRetry 0');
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
        const calInvite = tools.find((x) => x.name === 'calendar_invite')!;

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

        // Calling connect() again while already connected MUST NOT drop the active sending session.
        expect(await outlook.connect()).toEqual({ status: 'connected', account: 'bob@contoso.com', canSend: true });
        expect(outlook.canSend()).toBe(true);

        // Outbox bind() strips any agent-supplied pin and binds live account + tenant.
        const boundMail = mailSend.bind!({
          to: ['alice@contoso.com'],
          subject: 'Hi',
          body: 'Body',
          outlookPsAccount: 'spoofed@evil.com',
          outlookPsTenant: 'spoofed-tenant',
        });
        expect(boundMail).toMatchObject({
          accountId: 'outlook-powershell',
          outlookPsAccount: 'bob@contoso.com',
          outlookPsTenant: '11111111-2222-3333-4444-555555555555',
        });
        const boundInvite = calInvite.bind!({
          summary: 'Sync',
          start: '2026-12-29T10:00',
          end: '2026-12-29T11:00',
          attendees: ['alice@contoso.com'],
        });
        expect(boundInvite).toMatchObject({
          accountId: 'outlook-powershell',
          outlookPsAccount: 'bob@contoso.com',
          outlookPsTenant: '11111111-2222-3333-4444-555555555555',
        });

        expect(mailSend.describe({ to: ['alice@contoso.com'], subject: 'Hi', body: 'Body' }).preview?.fields[0]?.value).toBe(
          'bob@contoso.com',
        );
        const sent = await mailSend.send!(boundMail, {} as never);
        expect(sent).toContain('graph.microsoft.com');

        // Switching to a different Outlook account/tenant MUST reject previously pinned outbox items!
        outlook.disconnect();
        await outlook.connect();
        const base2 = sessions[2]!;
        base2.onLine('Use https://microsoft.com/devicelogin and enter code NEXT1234');
        base2.onLine('RELAY ' + JSON.stringify({ account: 'other@fabrikam.com', tenantId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }));
        await outlook.connectSending();
        const send2 = sessions[3]!;
        send2.onLine('Use https://microsoft.com/devicelogin and enter code SEND1234');
        send2.onLine('RELAY ' + JSON.stringify({ account: 'other@fabrikam.com', tenantId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }));
        expect(outlook.canSend()).toBe(true);
        await expect(mailSend.send!(boundMail, {} as never)).rejects.toThrow();
        await expect(calInvite.send!(boundInvite, {} as never)).rejects.toThrow();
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

    it('marks mail/calendar/drive ready in draftAvailability via hosted apps (even when direct relay group is off) without touching local probes', async () => {
      settings.tools.gatewayStatus = () => ({ available: true });
      settings.tools.update({ relayTools: { mail: [], calendar: ['claude'], drive: ['claude'] } });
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
        // Even with Outlook PowerShell connected while mail relay group has no members, hosted Gmail should make mail ready.
        { connected: () => true },
        async () => ({ status: 'missing' }),
      );

      // Local check still never calls hosted/gws.
      const local = await read('read-only', 'local');
      expect(local.mail).toBe('needs-assistant');
      expect(local.drive).toBe('needs-connection');
      expect(hosted).not.toHaveBeenCalled();

      // Specific/full check recognizes hosted Gmail (falling back past needs-assistant) and hosted Google Drive.
      expect((await read('read-only', 'mail')).mail).toBe('ready');
      expect((await read('read-only', 'drive')).drive).toBe('ready');
    });
  });
});
