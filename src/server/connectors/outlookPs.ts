import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse } from 'node:path';
import type { Writable } from 'node:stream';
import type { OutlookPsConnection } from '../../shared/types';
import { HttpError } from '../errors';
import { BREW_DIRS, findOnPath, isProgram } from '../executable';
import { t } from '../i18n';
import { LOGIN_TIMEOUT_MS } from '../login';
import { portableInstallEnv } from '../portableInstall';
import { CommandNotFoundError, runProcess, stripAnsi, type SpawnOptions } from '../process';
import { relayTmpDir, RUN_TMP_PREFIXES } from '../protect';
import type { CalendarEvent, NewEvent } from './caldav';
import { graphEvent, graphNewEvent } from './graph';
import { CONNECT_OUTLOOK, SEND_OUTLOOK } from './outlookPowerShell';
import { INSTALL_TEAMS, PROBE_TEAMS } from './teamsPowerShell';
import { installTeamsRuntime, publishTeamsDirectory, runtimeFolder, teamsModulesFolder, TeamsRuntimeError } from './teamsRuntime';

/*
 * Microsoft Graph PowerShell device-code session for Outlook Mail & Calendar without an Entra
 * app registration. Reuses the verified PowerShell 7 + SHA-512-pinned Microsoft.Graph.Authentication
 * runtime from `teamsRuntime.ts` / `teamsPowerShell.ts`.
 *
 * Security invariants (mirrored in `bend/security.bend`):
 * - The base session (`CONNECT_OUTLOOK`) only requests `User.Read`, `Mail.Read`, `Calendars.ReadWrite`
 *   and NEVER sends mail or writes drafts.
 * - Mail sending & drafts require an explicit separate device sign-in (`SEND_OUTLOOK`) bound to the
 *   exact same account and tenant (`outlookPsCanSend`).
 */

type Run = (
  script: string,
  options: Pick<SpawnOptions, 'signal' | 'timeoutMs' | 'onLine' | 'onSpawn' | 'keepStdinOpen'>,
) => Promise<number | null>;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Pure send-permission gate for Outlook PowerShell sessions.
 * Mirrors `outlook_ps_can_send` in `bend/security.bend`.
 */
export function outlookPsCanSend(hasSendSession: boolean, sameAccount: boolean, sameTenant: boolean): boolean {
  return hasSendSession && sameAccount && sameTenant;
}

/**
 * Pure outbox sender identity pinning check for Outlook PowerShell (`mail_send` and `calendar_invite`).
 * Mirrors `outlook_ps_outbox_sender_matches` in `bend/security.bend`:
 * An outbox item queued under one Outlook account/tenant MUST NEVER send if the user switches accounts or tenants.
 */
export function outlookPsOutboxSenderMatches(
  connected: boolean,
  pinnedAccount: string | undefined,
  pinnedTenant: string | undefined,
  currentAccount: string | undefined,
  currentTenant: string | undefined,
): boolean {
  if (!connected) return false;
  if (!pinnedAccount || !pinnedTenant || !currentAccount || !currentTenant) return false;
  return pinnedAccount.toLowerCase() === currentAccount.toLowerCase() && pinnedTenant === currentTenant;
}

const runPowerShell = async (script: string, options: Parameters<Run>[1], executable?: string): Promise<number | null> => {
  const env = portableInstallEnv();
  const systemDirs =
    process.platform === 'win32'
      ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7')]
      : [...BREW_DIRS, '/usr/bin', '/usr/local/microsoft/powershell/7'];
  const portable = join(runtimeFolder(), process.platform === 'win32' ? 'pwsh.exe' : 'pwsh');
  const bin = executable ?? (isProgram(portable) ? portable : findOnPath('pwsh', env, process.platform, systemDirs, isProgram));
  if (!bin) throw new CommandNotFoundError('pwsh');
  if (script === INSTALL_TEAMS) {
    const existing = await runPowerShell(PROBE_TEAMS, { signal: options.signal, timeoutMs: 15000 }, bin);
    if (existing !== 21) return existing;
    options.signal?.throwIfAborted();
  }
  const modules = teamsModulesFolder();
  env.RELAY_TEAMS_MODULES = modules;
  let privateHome: string | undefined;
  if ((script === CONNECT_OUTLOOK || script === SEND_OUTLOOK) && process.platform !== 'win32') {
    const tmpRoot = relayTmpDir();
    await mkdir(tmpRoot, { recursive: true, mode: 0o700 });
    privateHome = await mkdtemp(join(tmpRoot, RUN_TMP_PREFIXES.teams));
    await chmod(privateHome, 0o700).catch(() => {});
  }
  if (process.platform !== 'win32') {
    env.RELAY_TEAMS_USER_MODULES = join(
      env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(homedir(), '.local', 'share'),
      'powershell',
      'Modules',
    );
    if (privateHome) env.HOME = privateHome;
  }
  let moduleTemp: string | undefined;
  try {
    if (script === INSTALL_TEAMS) {
      await mkdir(dirname(modules), { recursive: true, mode: 0o700 });
      moduleTemp = await mkdtemp(modules + '-install-');
      env.RELAY_TEAMS_MODULE_STAGE = join(moduleTemp, 'modules');
      await mkdir(env.RELAY_TEAMS_MODULE_STAGE, { mode: 0o700 });
    }
    const result = await runProcess({
      ...options,
      bin,
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      env,
      cwd: parse(homedir()).root,
      maxCapture: 512,
    });
    if (result.timedOut) throw new Error(t().timedOut);
    const staged = env.RELAY_TEAMS_MODULE_STAGE;
    if (result.code === 0 && staged && existsSync(join(staged, 'Microsoft.Graph.Authentication'))) {
      await publishTeamsDirectory(staged, modules, options.signal!);
    }
    return result.code;
  } finally {
    if (moduleTemp) await rm(moduleTemp, { recursive: true, force: true, maxRetries: 3 });
    if (privateHome) await rm(privateHome, { recursive: true, force: true }).catch(() => {});
  }
};

function dependency(code: number | null): OutlookPsConnection {
  if (code === 0) return { status: 'signed-out' };
  if (code === 20) return { status: 'missing-powershell' };
  if (code === 21) return { status: 'missing-module' };
  return { status: 'error', message: t().teamsSetupFailed };
}

function messageIdSegment(id: unknown): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_+=/.-]{1,512}$/.test(id) || id === '.' || id === '..') {
    throw new Error(t().invalidField('id'));
  }
  return encodeURIComponent(id);
}

interface Pending {
  finish(value?: string, error?: Error): void;
}

class OutlookSession {
  tenantId?: string;
  private view?: OutlookPsConnection;
  private probe?: Promise<OutlookPsConnection>;
  private installation = 0;
  installTask?: Promise<void>;
  private controller?: AbortController;
  private stdin?: Writable;
  private signInTimer?: NodeJS.Timeout;
  private readTimer?: NodeJS.Timeout;
  private sequence = 0;
  private pending = new Map<number, Pending>();

  constructor(
    private run: Run,
    private sendingFor?: { account: string; tenantId: string },
    private onClose?: () => void,
  ) {}

  current(): OutlookPsConnection | undefined {
    return this.view;
  }

  connected(): boolean {
    return this.view?.status === 'connected';
  }

  account(): string | undefined {
    return this.view?.status === 'connected' ? this.view.account : undefined;
  }

  async status(): Promise<OutlookPsConnection> {
    if (this.view) return this.view;
    const installation = this.installation;
    const probe = (this.probe ??= this.run(PROBE_TEAMS, { timeoutMs: 15000 }).then(dependency, (err) => this.failure(err)));
    const available = await probe;
    if (probe === this.probe) this.probe = undefined;
    if (this.view) return this.view;
    return installation === this.installation ? available : this.status();
  }

  async install(installRuntime: (signal: AbortSignal) => Promise<void>): Promise<OutlookPsConnection> {
    if (this.controller && this.view) return this.view;
    this.installation++;
    this.probe = undefined;
    const controller = new AbortController();
    this.controller = controller;
    this.view = { status: 'installing' };
    const { signal } = controller;
    const module = () => this.run(INSTALL_TEAMS, { signal, timeoutMs: 180000 });
    const prepare = async () => {
      let result = await module().catch((err) => {
        if (err instanceof CommandNotFoundError) return 20;
        throw err;
      });
      if (result === 20) {
        signal.throwIfAborted();
        try {
          await installRuntime(signal);
        } catch (err) {
          if (err instanceof TeamsRuntimeError) throw err;
          throw new TeamsRuntimeError(t().teamsRuntimeRun);
        }
        signal.throwIfAborted();
        result = await module();
      }
      if (result !== 0) throw new Error(t().teamsSetupFailed);
      signal.throwIfAborted();
      if ((await this.run(PROBE_TEAMS, { signal, timeoutMs: 15000 })) !== 0) throw new Error(t().teamsSetupFailed);
    };
    const task = prepare().then(
      () => this.end(controller),
      (err) =>
        this.end(
          controller,
          signal.aborted
            ? undefined
            : {
                status: 'error',
                message: err instanceof TeamsRuntimeError ? err.message : t().teamsSetupFailed,
                retry: 'install',
              },
        ),
    );
    this.installTask = task;
    void task.finally(() => {
      if (this.installTask === task) this.installTask = undefined;
    });
    return this.view;
  }

  async connect(): Promise<OutlookPsConnection> {
    if (this.controller && this.view) return this.view;
    const controller = new AbortController();
    this.controller = controller;
    this.view = { status: 'signing-in' };
    this.signInTimer = setTimeout(() => this.end(controller, { status: 'error', message: t().oauthExpired }), LOGIN_TIMEOUT_MS);
    void this.run(this.sendingFor ? SEND_OUTLOOK : CONNECT_OUTLOOK, {
      signal: controller.signal,
      keepStdinOpen: true,
      onSpawn: (child) => {
        if (this.controller === controller) this.stdin = child.stdin ?? undefined;
      },
      onLine: (line) => {
        if (this.controller === controller) this.receive(controller, line);
      },
    }).then(
      (code) =>
        this.end(
          controller,
          code === 20 || code === 21 || code === 22
            ? dependency(code)
            : { status: 'error', message: code === 24 ? t().oauthExpired : t().oauthNoOutlookAccess },
        ),
      (err) => this.end(controller, this.failure(err)),
    );
    return this.view;
  }

  disconnect(): void {
    if (this.view?.status === 'installing') {
      this.controller?.abort();
      return;
    }
    if (this.controller) this.end(this.controller);
    this.view = undefined;
  }

  private failure(err: unknown): OutlookPsConnection {
    return err instanceof CommandNotFoundError ? { status: 'missing-powershell' } : { status: 'error', message: t().teamsSetupFailed };
  }

  private end(controller: AbortController, view?: OutlookPsConnection, cause?: Error): void {
    if (this.controller !== controller) return;
    this.controller = undefined;
    this.tenantId = undefined;
    this.onClose?.();
    this.stdin = undefined;
    clearTimeout(this.signInTimer);
    clearTimeout(this.readTimer);
    this.view = view?.status === 'error' ? view : undefined;
    controller.abort();
    for (const request of this.pending.values())
      request.finish(undefined, cause ?? new Error(view?.status === 'error' ? view.message : t().appsConnectFirst));
  }

  private receive(controller: AbortController, line: string): void {
    if (!line.startsWith('RELAY ')) {
      const clean = stripAnsi(line);
      const url = clean.match(/https:\/\/(?:login\.microsoft\.com\/device|(?:www\.)?microsoft\.com\/devicelogin)(?=\s|$)/i)?.[0];
      if (!url) return;
      const code = clean.match(/\b[A-Z0-9]{8,12}\b/)?.[0];
      if (code && this.view?.status === 'signing-in') this.view = { status: 'signing-in', code, url };
      else this.end(controller, { status: 'error', message: t().oauthNoOutlookAccess });
      return;
    }
    try {
      const event = JSON.parse(line.slice(6));
      if (typeof event.authError === 'string' && /^AADSTS\d{4,9}$/.test(event.authError)) {
        this.end(controller, { status: 'error', message: t().oauthNoOutlookAccess + ' (' + event.authError + ')' });
      } else if (typeof event.account === 'string' && this.view?.status === 'signing-in' && this.view.code && event.account.length <= 320) {
        this.tenantId = typeof event.tenantId === 'string' && GUID.test(event.tenantId) ? event.tenantId.toLowerCase() : undefined;
        if (
          this.sendingFor &&
          (this.tenantId !== this.sendingFor.tenantId || event.account.toLowerCase() !== this.sendingFor.account.toLowerCase())
        ) {
          this.end(controller, { status: 'error', message: t().outlookSendingChanged });
          return;
        }
        clearTimeout(this.signInTimer);
        this.view = { status: 'connected', account: event.account };
      } else if (this.connected() && this.pending.has(event.id)) {
        if (event.error === 'graph' && event.status === 401) {
          const message = this.sendingFor ? t().outlookSendingConnect : t().oauthNoOutlookAccess;
          this.end(controller, { status: 'error', message }, new HttpError(409, message));
          return;
        }
        const head = this.pending.keys().next().value === event.id;
        const pending = this.pending.get(event.id)!;
        if (head) clearTimeout(this.readTimer);
        if (event.error === 'size') pending.finish(undefined, new Error(t().appsTooLarge));
        else if (event.error === 'graph') pending.finish(undefined, new Error(`outlook · HTTP ${event.status}`));
        else if (typeof event.json === 'string') pending.finish(event.json);
        else pending.finish(undefined, new Error(t().oauthNoOutlookAccess));
        if (head) this.armTimer(controller);
      }
    } catch {
      this.end(controller, { status: 'error', message: t().oauthNoOutlookAccess });
    }
  }

  private armTimer(controller: AbortController): void {
    clearTimeout(this.readTimer);
    if (!this.pending.size || this.controller !== controller) return;
    this.readTimer = setTimeout(() => this.end(controller, { status: 'error', message: t().timedOut }), 25000);
  }

  request(payload: { method: 'GET' | 'POST'; uri: string; body?: Record<string, unknown>; prefer?: string }): Promise<unknown> {
    if (!this.connected() || !this.stdin?.writable || !this.controller) {
      return Promise.reject(new Error(this.sendingFor ? t().outlookSendingConnect : t().appsConnectFirst));
    }
    const controller = this.controller;
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const finish = (value?: string, error?: Error) => {
        if (!this.pending.delete(id)) return;
        if (error) reject(error);
        else {
          try {
            resolve(JSON.parse(value ?? '{}'));
          } catch {
            reject(new Error(t().oauthNoOutlookAccess));
          }
        }
      };
      this.pending.set(id, { finish });
      if (this.pending.size === 1) this.armTimer(controller);
      this.stdin!.write(JSON.stringify({ id, ...payload }) + '\n', (err) => {
        if (err) this.end(controller, { status: 'error', message: t().oauthNoOutlookAccess });
      });
    });
  }
}

export interface OutlookPsMailSummary {
  id: string;
  date: string;
  from: string;
  subject: string;
  preview?: string;
}

export interface OutlookPsMailMessage {
  id: string;
  date: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  body: string;
}

export interface OutlookPsMailDraft {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
}

function formatAddress(a?: { emailAddress?: { name?: string; address?: string } }): string {
  const addr = a?.emailAddress?.address ?? '';
  const name = a?.emailAddress?.name?.trim();
  return name && addr && name.toLowerCase() !== addr.toLowerCase() ? `${name} <${addr}>` : addr;
}

function toRecipients(list: string[]) {
  return list.map((address) => ({ emailAddress: { address } }));
}

/** Process-scoped Microsoft Graph PowerShell session for Outlook Mail & Calendar. */
export class OutlookGraph {
  private readonly session: OutlookSession;
  private sending?: OutlookSession;

  constructor(
    private run: Run = runPowerShell,
    private installRuntime: (signal: AbortSignal) => Promise<void> = (signal) =>
      installTeamsRuntime(signal, (exe) => runPowerShell(PROBE_TEAMS, { signal, timeoutMs: 15000 }, exe), portableInstallEnv()),
  ) {
    this.session = new OutlookSession(run, undefined, () => this.disconnectSending());
  }

  connected(): boolean {
    return this.session.connected();
  }

  account(): string | undefined {
    return this.session.account();
  }

  tenantId(): string | undefined {
    return this.session.tenantId;
  }

  canSend(): boolean {
    const baseAccount = this.session.account();
    const sendAccount = this.sending?.account();
    return outlookPsCanSend(
      Boolean(this.sending?.connected()),
      Boolean(baseAccount && sendAccount && baseAccount.toLowerCase() === sendAccount.toLowerCase()),
      Boolean(this.session.tenantId && this.sending?.tenantId && this.session.tenantId === this.sending.tenantId),
    );
  }

  private withSending(view: OutlookPsConnection): OutlookPsConnection {
    if (view.status !== 'connected') return view;
    const send = this.sending?.current();
    if (this.canSend()) return { ...view, canSend: true };
    if (send?.status === 'signing-in') return { ...view, sending: { status: 'signing-in', code: send.code, url: send.url } };
    if (send?.status === 'error') return { ...view, sending: { status: 'error', message: send.message } };
    return view;
  }

  async status(): Promise<OutlookPsConnection> {
    return this.withSending(await this.session.status());
  }

  async install(): Promise<OutlookPsConnection> {
    return this.withSending(await this.session.install(this.installRuntime));
  }

  async connect(): Promise<OutlookPsConnection> {
    if (!this.session.connected()) this.disconnectSending();
    return this.withSending(await this.session.connect());
  }

  running(): number {
    return this.session.installTask ? 1 : 0;
  }

  async shutdown(): Promise<void> {
    this.disconnect();
    await this.session.installTask;
  }

  disconnect(): void {
    this.disconnectSending();
    this.session.disconnect();
  }

  async connectSending(): Promise<OutlookPsConnection> {
    const base = await this.session.status();
    if (base.status !== 'connected' || !this.session.tenantId) throw new HttpError(409, t().appsConnectFirst);
    if (!this.sending || this.sending.current()?.status === 'error') {
      this.sending = new OutlookSession(this.run, { account: base.account, tenantId: this.session.tenantId });
    }
    await this.sending.connect();
    return this.withSending(base);
  }

  disconnectSending(): void {
    this.sending?.disconnect();
    this.sending = undefined;
  }

  async searchMail(opts: { query?: string; from?: string; since?: string; limit?: number }): Promise<OutlookPsMailSummary[]> {
    const limit = Math.max(1, Math.min(50, opts.limit ?? 20));
    const params = new URLSearchParams({
      $top: String(limit),
      $select: 'id,receivedDateTime,from,subject,bodyPreview',
      $orderby: 'receivedDateTime desc',
    });
    const parts: string[] = [];
    if (opts.query?.trim()) parts.push(opts.query.trim().replace(/"/g, ' '));
    if (opts.from?.trim()) parts.push(`from:${opts.from.trim().replace(/"/g, ' ')}`);
    if (parts.length) {
      params.delete('$orderby');
      params.set('$search', `"${parts.join(' ').slice(0, 200)}"`);
    } else if (opts.since && /^\d{4}-\d{2}-\d{2}$/.test(opts.since)) {
      params.set('$filter', `receivedDateTime ge ${opts.since}T00:00:00Z`);
    }
    const page = (await this.session.request({
      method: 'GET',
      uri: `https://graph.microsoft.com/v1.0/me/messages?${params.toString()}`,
    })) as {
      value?: {
        id: string;
        receivedDateTime?: string;
        from?: { emailAddress?: { name?: string; address?: string } };
        subject?: string;
        bodyPreview?: string;
      }[];
    };
    return (page.value ?? []).map((m) => ({
      id: m.id,
      date: m.receivedDateTime ?? '',
      from: formatAddress(m.from),
      subject: m.subject ?? '',
      ...(m.bodyPreview ? { preview: m.bodyPreview.slice(0, 240) } : {}),
    }));
  }

  async readMail(id: string): Promise<OutlookPsMailMessage> {
    const seg = messageIdSegment(id);
    const m = (await this.session.request({
      method: 'GET',
      uri: `https://graph.microsoft.com/v1.0/me/messages/${seg}?$select=id,receivedDateTime,from,toRecipients,ccRecipients,subject,body`,
      prefer: 'outlook.body-content-type="text"',
    })) as {
      id?: string;
      receivedDateTime?: string;
      from?: { emailAddress?: { name?: string; address?: string } };
      toRecipients?: { emailAddress?: { name?: string; address?: string } }[];
      ccRecipients?: { emailAddress?: { name?: string; address?: string } }[];
      subject?: string;
      body?: { content?: string };
    };
    const cc = (m.ccRecipients ?? []).map(formatAddress).filter(Boolean).join(', ');
    return {
      id: m.id ?? id,
      date: m.receivedDateTime ?? '',
      from: formatAddress(m.from),
      to: (m.toRecipients ?? []).map(formatAddress).filter(Boolean).join(', '),
      ...(cc ? { cc } : {}),
      subject: m.subject ?? '',
      body: m.body?.content ?? '',
    };
  }

  async draftMail(m: OutlookPsMailDraft): Promise<string> {
    if (!this.canSend() || !this.sending) throw new HttpError(409, t().outlookSendingConnect);
    const created = (await this.sending.request({
      method: 'POST',
      uri: 'https://graph.microsoft.com/v1.0/me/messages',
      body: {
        subject: m.subject,
        body: { contentType: 'Text', content: m.body },
        toRecipients: toRecipients(m.to),
        ...(m.cc.length ? { ccRecipients: toRecipients(m.cc) } : {}),
        ...(m.bcc.length ? { bccRecipients: toRecipients(m.bcc) } : {}),
      },
    })) as { id?: string };
    return created.id ?? '';
  }

  async sendMail(m: OutlookPsMailDraft): Promise<void> {
    if (!this.canSend() || !this.sending) throw new HttpError(409, t().outlookSendingConnect);
    await this.sending.request({
      method: 'POST',
      uri: 'https://graph.microsoft.com/v1.0/me/sendMail',
      body: {
        message: {
          subject: m.subject,
          body: { contentType: 'Text', content: m.body },
          toRecipients: toRecipients(m.to),
          ...(m.cc.length ? { ccRecipients: toRecipients(m.cc) } : {}),
          ...(m.bcc.length ? { bccRecipients: toRecipients(m.bcc) } : {}),
        },
        saveToSentItems: true,
      },
    });
  }

  async listEvents(from: number, to: number): Promise<CalendarEvent[]> {
    const start = new Date(from).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const end = new Date(to).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const select =
      'id,iCalUId,subject,isAllDay,start,end,originalStartTimeZone,originalEndTimeZone,location,bodyPreview,attendees,isCancelled';
    const uri =
      `https://graph.microsoft.com/v1.0/me/calendar/calendarView?startDateTime=${encodeURIComponent(start)}` +
      `&endDateTime=${encodeURIComponent(end)}&$top=200&$orderby=start/dateTime&$select=${select}`;
    const page = (await this.session.request({
      method: 'GET',
      uri,
      prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"',
    })) as { value?: Parameters<typeof graphEvent>[0][] };
    return (page.value ?? []).map(graphEvent);
  }

  async addEvent(e: NewEvent): Promise<void> {
    await this.session.request({
      method: 'POST',
      uri: 'https://graph.microsoft.com/v1.0/me/calendar/events',
      body: graphNewEvent(e),
    });
  }
}
