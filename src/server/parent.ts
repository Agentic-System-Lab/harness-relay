import { PROACTIVE_LIMITS } from '../shared/proactive';
import type {
  DesktopToServer,
  DesktopUpdate,
  DesktopWslStatus,
  ServerToDesktop,
  TailscaleDesktopStatus,
  TailscaleSetupOutcome,
} from '../shared/types';

/**
 * The desktop app (desktop/) runs the server in an Electron utility process, which has
 * `process.parentPort` to talk to the app; on Windows, by default, in WSL2 instead (desktop/src/wsl.ts),
 * through `wsl.exe`, where no such port reaches: there the two talk over the server's stdin and stdout
 * (`RELAY_PARENT=stdio`, `stdioParentPort`). Started any other way (`npm start`, `npm run dev`), the
 * server has no parent to talk to.
 */
interface ParentPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
}

/**
 * What starts a message from the server on its stdout in WSL (`stdioParentPort`): the record separator,
 * which no log line has and JSON never writes as it is (it escapes it). The rest of stdout is its log.
 */
export const PARENT_LINE = '\u001e';

/**
 * Electron's parent port over stdio, for a server the app started in WSL: the app's messages come as
 * lines of JSON on `input`, the server's go out through `write` as `PARENT_LINE` + JSON + a newline,
 * one write each (a pipe's write is never split by another), between whatever else it logs. `input`
 * ending means the app (or its `wsl.exe`) is gone: the listeners hear `shutdown`, as when it asks, so
 * that the server stops its agents and exits instead of running on with nobody to stop it.
 */
export function stdioParentPort(input: NodeJS.ReadableStream, write: (line: string) => void): ParentPort {
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const deliver = (data: unknown) => {
    for (const listener of listeners) listener({ data });
  };
  let rest = '';
  let droppingLongLine = false;
  input.setEncoding?.('utf8');
  input.on('data', (chunk: string | Buffer) => {
    const piece = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (droppingLongLine) {
      const nl = piece.indexOf('\n');
      if (nl < 0) return;
      droppingLongLine = false;
      rest = piece.slice(nl + 1);
    } else {
      rest += piece;
    }
    let at: number;
    while ((at = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, at).trim();
      rest = rest.slice(at + 1);
      if (!line || Buffer.byteLength(line, 'utf8') > PROACTIVE_LIMITS.stdioMaxLineBytes) continue;
      try {
        deliver(JSON.parse(line));
      } catch {
        // Not a message: nothing the app sends.
      }
    }
    if (Buffer.byteLength(rest, 'utf8') > PROACTIVE_LIMITS.stdioMaxLineBytes) {
      rest = '';
      droppingLongLine = true;
    }
  });
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    deliver({ type: 'shutdown' } satisfies DesktopToServer);
  };
  input.on('end', end);
  input.on('close', end);
  input.on('error', end);
  return {
    postMessage: (message) => write(`${PARENT_LINE}${JSON.stringify(message)}\n`),
    on: (_event, listener) => {
      listeners.push(listener);
      // Stdin ended before this listener came (while the server was starting): it hears the shutdown too.
      if (ended) queueMicrotask(() => listener({ data: { type: 'shutdown' } satisfies DesktopToServer }));
    },
  };
}

export interface DesktopParent {
  send(message: ServerToDesktop): void;
  /** Called when the app asks the server to stop (before it quits, or to restart it). */
  onShutdown(fn: () => void): void;
  /**
   * Answers the app's requests for a sign-in link (it opens the chat with one). Only the app can ask:
   * the port is private to the two processes, and the link never goes through the log.
   */
  onSignInLink(fn: () => string): void;
  /** Answers the app's requests for how many conversations have agents at work (`fn`). */
  onBusy(fn: () => number): void;
  /** Told what the app says of its updates, each time that changes. */
  onUpdate(fn: (update: DesktopUpdate) => void): void;
  /** Windows: told what the app says of its WSL2 runtime and setup state, each time that changes. */
  onWsl(fn: (wsl: DesktopWslStatus) => void): void;
  /** Receives ephemeral screen frames from the desktop host (Labs Proactive). */
  onProactiveFrame(fn: (frame: Extract<DesktopToServer, { type: 'proactive-frame' }>) => void): void;
  /** Receives desktop host sensing state updates (idle, sleep, permission, wayland). */
  onProactiveHostState(fn: (state: Extract<DesktopToServer, { type: 'proactive-host-state' }>) => void): void;
  /** Receives tray or floating-toast user actions from the desktop host. */
  onProactiveUserAction(fn: (action: Extract<DesktopToServer, { type: 'proactive-user-action' }>) => void): void;
  /**
   * In WSL (`RELAY_PARENT=stdio`), which has no folder dialog: the app opens Windows' own and answers
   * with the folders chosen, as paths the server reads (none when cancelled, or when `signal` ends the
   * wait). Undefined elsewhere, where the server opens the system's dialog itself (folderPicker.ts).
   */
  pickFolder?(o: { title: string; start: string; signal?: AbortSignal }): Promise<string[]>;
  /**
   * Asks the desktop app for the private Tailscale HTTPS address sharing `port` (undefined when none,
   * or when the app does not answer in time). Works over both Electron's parentPort and WSL2's stdio
   * pipe (in WSL2, Tailscale runs on Windows where the server cannot reach it).
   */
  phoneAddress(port: number, o?: { timeoutMs?: number; signal?: AbortSignal }): Promise<string | undefined>;
  /** Asks the desktop app for live Tailscale installation/connection/persistence status for `port`. */
  tailscaleStatus(port: number, o?: { timeoutMs?: number; signal?: AbortSignal }): Promise<TailscaleDesktopStatus | undefined>;
  /** Asks the desktop app to configure persistent `--bg` Tailscale Serve sharing for `port`. */
  tailscaleSetup(port: number, o?: { timeoutMs?: number; signal?: AbortSignal }): Promise<TailscaleSetupOutcome>;
}

/** The desktop app that started this server, or undefined when nothing did. */
export function desktopParent(
  proc: {
    parentPort?: unknown;
    stdin?: NodeJS.ReadableStream;
    stdout?: { write(s: string): unknown; on?(event: 'error', fn: (err: Error) => void): unknown };
    stderr?: { on?(event: 'error', fn: (err: Error) => void): unknown };
  } = process as {
    parentPort?: unknown;
  },
  env: NodeJS.ProcessEnv = process.env,
): DesktopParent | undefined {
  const stdio = env.RELAY_PARENT === 'stdio';
  const stdin = stdio ? (proc.stdin ?? process.stdin) : undefined;
  const stdout = proc.stdout ?? process.stdout;
  if (stdio) {
    // The app or its wsl.exe gone (stdin ends: shutdown), writing the log fails (EPIPE): an error no
    // one handled would end the server midway through stopping its agents, so it is dropped.
    const outs: { on?(event: 'error', fn: (err: Error) => void): unknown }[] = [stdout, proc.stderr ?? process.stderr];
    for (const out of outs) out.on?.('error', () => {});
  }
  const port = (stdin ? stdioParentPort(stdin, (line) => void stdout.write(line)) : proc.parentPort) as ParentPort | undefined;
  if (!port || typeof port.postMessage !== 'function' || typeof port.on !== 'function') return undefined;
  /** The folder dialogs waiting for the app's answer, by id. */
  const picks = new Map<number, (folders: string[]) => void>();
  let nextPick = 0;
  /** The phone-address queries waiting for the app's answer, by id. */
  const phoneQueries = new Map<number, (url: string | undefined) => void>();
  let nextPhoneQuery = 0;
  /** The tailscale-status queries waiting for the app's answer, by id. */
  const tailscaleStatusQueries = new Map<number, (status: TailscaleDesktopStatus | undefined) => void>();
  let nextTailscaleStatusQuery = 0;
  /** The tailscale-setup requests waiting for the app's answer, by id. */
  const tailscaleSetupQueries = new Map<number, (outcome: TailscaleSetupOutcome) => void>();
  let nextTailscaleSetupQuery = 0;
  let closed = false;
  port.on('message', (event) => {
    const message = event?.data as DesktopToServer | undefined;
    if (message?.type === 'shutdown') {
      closed = true;
      for (const done of [...picks.values()]) done([]);
      for (const done of [...phoneQueries.values()]) done(undefined);
      for (const done of [...tailscaleStatusQueries.values()]) done(undefined);
      for (const done of [...tailscaleSetupQueries.values()]) done({ kind: 'failed', output: 'Desktop app stopped' });
      return;
    }
    if (stdio && message?.type === 'picked-folder' && typeof message.id === 'number') {
      const folders = Array.isArray(message.folders) ? message.folders.filter((f): f is string => typeof f === 'string' && f !== '') : [];
      picks.get(message.id)?.(folders);
      return;
    }
    if (message?.type === 'phone-address' && typeof message.id === 'number') {
      const url = typeof message.url === 'string' && message.url ? message.url : undefined;
      phoneQueries.get(message.id)?.(url);
      return;
    }
    if (message?.type === 'tailscale-status' && typeof message.id === 'number') {
      tailscaleStatusQueries.get(message.id)?.(message.status);
      return;
    }
    if (message?.type === 'tailscale-setup' && typeof message.id === 'number') {
      tailscaleSetupQueries.get(message.id)?.(message.outcome);
    }
  });
  return {
    send: (message) => port.postMessage(message),
    onShutdown(fn) {
      port.on('message', (event) => {
        if ((event?.data as DesktopToServer | undefined)?.type === 'shutdown') fn();
      });
    },
    onSignInLink(fn) {
      port.on('message', (event) => {
        if ((event?.data as DesktopToServer | undefined)?.type === 'sign-in-link')
          port.postMessage({ type: 'sign-in-link', link: fn() } satisfies ServerToDesktop);
      });
    },
    onBusy(fn) {
      port.on('message', (event) => {
        if ((event?.data as DesktopToServer | undefined)?.type === 'busy')
          port.postMessage({ type: 'busy', conversations: fn() } satisfies ServerToDesktop);
      });
    },
    onUpdate(fn) {
      port.on('message', (event) => {
        const message = event?.data as DesktopToServer | undefined;
        if (message?.type === 'update' && message.update && typeof message.update === 'object') fn(message.update);
      });
    },
    onWsl(fn) {
      port.on('message', (event) => {
        const message = event?.data as DesktopToServer | undefined;
        if (message?.type === 'wsl' && message.wsl && typeof message.wsl === 'object') fn(message.wsl);
      });
    },
    onProactiveFrame(fn) {
      port.on('message', (event) => {
        const message = event?.data as DesktopToServer | undefined;
        if (message?.type === 'proactive-frame' && typeof message.frameId === 'string' && typeof message.dataBase64 === 'string') {
          fn(message);
        }
      });
    },
    onProactiveHostState(fn) {
      port.on('message', (event) => {
        const message = event?.data as DesktopToServer | undefined;
        if (message?.type === 'proactive-host-state' && typeof message.state === 'string') fn(message);
      });
    },
    onProactiveUserAction(fn) {
      port.on('message', (event) => {
        const message = event?.data as DesktopToServer | undefined;
        if (message?.type === 'proactive-user-action' && typeof message.action === 'string') fn(message);
      });
    },
    ...(stdio
      ? {
          pickFolder: ({ title, start, signal }: { title: string; start: string; signal?: AbortSignal }) =>
            new Promise<string[]>((done) => {
              if (closed || signal?.aborted) return done([]);
              const id = ++nextPick;
              const finish = (folders: string[]) => {
                picks.delete(id);
                signal?.removeEventListener('abort', cancel);
                done(folders);
              };
              const cancel = () => finish([]);
              signal?.addEventListener('abort', cancel, { once: true });
              picks.set(id, finish);
              port.postMessage({ type: 'pick-folder', id, title, start } satisfies ServerToDesktop);
            }),
        }
      : {}),
    phoneAddress: (serverPort: number, { timeoutMs = 10_000, signal } = {}) =>
      new Promise<string | undefined>((done) => {
        if (closed || signal?.aborted) return done(undefined);
        const id = ++nextPhoneQuery;
        let settled = false;
        const finish = (url: string | undefined) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          phoneQueries.delete(id);
          signal?.removeEventListener('abort', cancel);
          done(url);
        };
        const cancel = () => finish(undefined);
        const timer = setTimeout(cancel, timeoutMs);
        timer.unref?.();
        signal?.addEventListener('abort', cancel, { once: true });
        phoneQueries.set(id, finish);
        port.postMessage({ type: 'phone-address', id, port: serverPort } satisfies ServerToDesktop);
      }),
    tailscaleStatus: (serverPort: number, { timeoutMs = 12_000, signal } = {}) =>
      new Promise<TailscaleDesktopStatus | undefined>((done) => {
        if (closed || signal?.aborted) return done(undefined);
        const id = ++nextTailscaleStatusQuery;
        let settled = false;
        const finish = (status: TailscaleDesktopStatus | undefined) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          tailscaleStatusQueries.delete(id);
          signal?.removeEventListener('abort', cancel);
          done(status);
        };
        const cancel = () => finish(undefined);
        const timer = setTimeout(cancel, timeoutMs);
        timer.unref?.();
        signal?.addEventListener('abort', cancel, { once: true });
        tailscaleStatusQueries.set(id, finish);
        port.postMessage({ type: 'tailscale-status', id, port: serverPort } satisfies ServerToDesktop);
      }),
    tailscaleSetup: (serverPort: number, { timeoutMs = 35_000, signal } = {}) =>
      new Promise<TailscaleSetupOutcome>((done) => {
        if (closed || signal?.aborted) return done({ kind: 'failed', output: 'Request cancelled' });
        const id = ++nextTailscaleSetupQuery;
        let settled = false;
        const finish = (outcome: TailscaleSetupOutcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          tailscaleSetupQueries.delete(id);
          signal?.removeEventListener('abort', cancel);
          done(outcome);
        };
        const cancel = () => finish({ kind: 'failed', output: 'Timed out waiting for Tailscale setup' });
        const timer = setTimeout(cancel, timeoutMs);
        timer.unref?.();
        signal?.addEventListener('abort', cancel, { once: true });
        tailscaleSetupQueries.set(id, finish);
        port.postMessage({ type: 'tailscale-setup', id, port: serverPort } satisfies ServerToDesktop);
      }),
  };
}
