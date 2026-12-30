import { randomBytes } from 'node:crypto';
import type { ClientRequestArgs } from 'node:http';
import { createConnection, createServer, isIP, type AddressInfo, type Server, type Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';
import {
  decodeU32Payload,
  encodeOpenPayload,
  encodeU16Payload,
  encodeU32Payload,
  encodeWslBridgeFrame,
  WSL_BRIDGE_FRAME,
  WSL_BRIDGE_HANDSHAKE_MAX_BYTES,
  WSL_BRIDGE_HANDSHAKE_TIMEOUT_MS,
  WSL_BRIDGE_INITIAL_WINDOW,
  WSL_BRIDGE_MAX_CHUNK_BYTES,
  WSL_BRIDGE_MAX_STREAMS,
  WSL_BRIDGE_WINDOW_STEP,
  wslBridgeAuthValid,
  wslBridgeFallbackAllowed,
  wslBridgePortAllowed,
  WslBridgeFrameDecoder,
} from '../shared/wslBridge';
import { isLoopbackHost, relayPorts } from './relaySandbox';

/*
 * Server-side WSL2 loopback bridge (`WslHostBridge`):
 *
 * When the Windows desktop app runs Harness Relay's server inside WSL2 (`RELAY_PARENT=stdio`),
 * WSL2's default NAT networking mode prevents processes inside WSL2 from reaching servers bound to
 * Windows' `127.0.0.1` (such as llama.cpp, Ollama, LM Studio, vLLM, or local HTTP MCP servers).
 *
 * This bridge listens on an ephemeral loopback port (`tunnelPort`) inside WSL2 protected by a
 * per-run 256-bit random token sent exclusively over the private desktop stdio IPC channel. The
 * Windows desktop app (`desktop/src/wslBridge.ts`) connects through WSL2's built-in Windows -> WSL2
 * localhost forwarding and multiplexes on-demand TCP connections to Windows' loopback.
 *
 * Key invariants:
 * - WSL2-local connections are ALWAYS attempted first: if a server runs inside WSL2 or the user
 *   already uses `networkingMode=mirrored`, direct local connections succeed with zero tunnel hop.
 * - Harness Relay NEVER binds the target port (e.g. 8090 or 11434) inside WSL2, so WSL2's
 *   `localhostForwarding` never steals Windows ports or creates forwarding loops.
 * - `tunnelPort` is registered in `relayPorts()` so neither sandboxes nor browser tools can reach it.
 * - Every ephemeral forwarder port allocated for child processes (CLIs / HTTP MCP servers) is
 *   immediately announced via `FORBID_PORT` to Windows so Windows can never dial back into WSL2.
 */

const DEFAULT_KEEPALIVE_MS = 30_000;
const DEFAULT_OPEN_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_TIMEOUT_MS = 150;

function errnoError(code: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message ?? `WSL bridge connection failed (${code})`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

/**
 * One multiplexed TCP stream routed through `WslHostBridge` to a Windows loopback port.
 * Implements credit-based flow control and minimal `net.Socket` compatibility methods so Node's
 * `http.request`, `https.request` (`tls.connect`), and `socket.pipe()` treat it like a real socket.
 */
export class WslBridgeStream extends Duplex {
  readonly remoteAddress = '127.0.0.1';
  readonly remoteFamily = 'IPv4';
  readonly localAddress = '127.0.0.1';
  readonly localPort = 0;
  readonly connecting = false;

  private sendWindow = WSL_BRIDGE_INITIAL_WINDOW;
  private unackedRead = 0;
  private readPaused = false;
  private remoteClosed = false;
  private localFinSent = false;
  private pendingWrite?: { buf: Buffer; offset: number; cb: (err?: Error | null) => void };
  private idleMs = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly streamId: number,
    readonly remotePort: number,
    private readonly sendFrame: (type: number, streamId: number, payload?: Buffer) => boolean,
    private readonly onClosed: (streamId: number, sendRst: boolean) => void,
  ) {
    super();
  }

  address(): AddressInfo {
    return { address: '127.0.0.1', family: 'IPv4', port: 0 };
  }

  setNoDelay(_noDelay?: boolean): this {
    return this;
  }

  setKeepAlive(_enable?: boolean, _initialDelay?: number): this {
    return this;
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  destroySoon(): void {
    this.end();
  }

  setTimeout(msecs: number, callback?: () => void): this {
    if (callback) this.once('timeout', callback);
    this.idleMs = msecs > 0 ? msecs : 0;
    this.bumpIdle();
    return this;
  }

  private bumpIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    if (this.idleMs > 0 && !this.destroyed) {
      this.idleTimer = setTimeout(() => {
        this.idleTimer = undefined;
        if (!this.destroyed) this.emit('timeout');
      }, this.idleMs);
      this.idleTimer.unref?.();
    }
  }

  /** Called by `WslHostBridge` when DATA arrives from Windows for this stream. */
  handleData(payload: Buffer): void {
    if (this.destroyed || this.remoteClosed) return;
    this.bumpIdle();
    if (payload.length === 0) return;
    const keepGoing = this.push(payload);
    this.unackedRead += payload.length;
    if (keepGoing) {
      this.flushWindow();
    } else {
      this.readPaused = true;
    }
  }

  /** Called by `WslHostBridge` when the Windows peer grants additional send window credit. */
  handleWindow(increment: number): void {
    if (this.destroyed || increment <= 0) return;
    this.sendWindow += increment;
    this.drainPendingWrite();
  }

  /** Called by `WslHostBridge` when the Windows target half-closed its write side. */
  handleFin(): void {
    if (this.remoteClosed || this.destroyed) return;
    this.remoteClosed = true;
    this.push(null);
  }

  /** Called by `WslHostBridge` when the Windows target or tunnel aborted the stream. */
  handleReset(err?: Error): void {
    this.remoteClosed = true;
    if (!this.destroyed) {
      this.destroy(err);
    }
  }

  private flushWindow(): void {
    if (this.destroyed || this.remoteClosed || this.unackedRead < WSL_BRIDGE_WINDOW_STEP) return;
    const inc = this.unackedRead;
    this.unackedRead = 0;
    this.sendFrame(WSL_BRIDGE_FRAME.WINDOW, this.streamId, encodeU32Payload(inc));
  }

  override _read(_size: number): void {
    if (this.readPaused) {
      this.readPaused = false;
      if (this.unackedRead > 0 && !this.destroyed && !this.remoteClosed) {
        const inc = this.unackedRead;
        this.unackedRead = 0;
        this.sendFrame(WSL_BRIDGE_FRAME.WINDOW, this.streamId, encodeU32Payload(inc));
      }
    }
  }

  override _write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    if (buf.length === 0) {
      callback();
      return;
    }
    this.bumpIdle();
    this.pendingWrite = { buf, offset: 0, cb: callback };
    this.drainPendingWrite();
  }

  private drainPendingWrite(): void {
    const pending = this.pendingWrite;
    if (!pending || this.destroyed) return;
    while (pending.offset < pending.buf.length && this.sendWindow > 0) {
      const take = Math.min(WSL_BRIDGE_MAX_CHUNK_BYTES, this.sendWindow, pending.buf.length - pending.offset);
      const slice = pending.buf.subarray(pending.offset, pending.offset + take);
      if (!this.sendFrame(WSL_BRIDGE_FRAME.DATA, this.streamId, slice)) {
        this.pendingWrite = undefined;
        pending.cb(errnoError('ECONNRESET', 'WSL host bridge disconnected'));
        return;
      }
      pending.offset += take;
      this.sendWindow -= take;
    }
    if (pending.offset >= pending.buf.length) {
      this.pendingWrite = undefined;
      pending.cb();
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (!this.localFinSent && !this.destroyed) {
      this.localFinSent = true;
      this.sendFrame(WSL_BRIDGE_FRAME.FIN, this.streamId);
    }
    callback();
  }

  override _destroy(err: Error | null, callback: (error?: Error | null) => void): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const pending = this.pendingWrite;
    this.pendingWrite = undefined;
    if (pending) pending.cb(err ?? errnoError('ECONNRESET', 'Stream destroyed'));
    // Suppress RST only when both halves closed cleanly with no error; otherwise always notify Windows
    // so target sockets and stream slots never leak when the local side aborts after sending FIN.
    const sendRst = Boolean(err) || !this.remoteClosed || !this.localFinSent;
    this.onClosed(this.streamId, sendRst);
    callback(err);
  }
}

interface PendingOpen {
  port: number;
  resolve: (stream: WslBridgeStream) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

interface ForwarderEntry {
  port: number;
  targetPort: number;
  familyPref: 0 | 1;
  server: Server;
}

export interface WslHostBridgeOptions {
  /** Returns Harness Relay's own ports (never dialed or forwarded). Defaults to `relayPorts()`. */
  relayPorts?: () => number[];
  /** Keepalive ping interval in ms (0 disables periodic pings). */
  keepaliveMs?: number;
  /** Maximum time to wait for Windows to open a target TCP connection. */
  openTimeoutMs?: number;
  /** Timeout for the quick local WSL2 TCP probe before allocating a forwarder. */
  probeTimeoutMs?: number;
  /** Optional custom local dialer (injectable in unit tests to simulate WSL2 NAT `ECONNREFUSED`). */
  localDial?: (host: string, port: number) => Socket;
}

/**
 * WSL2-side loopback bridge server.
 * Listens on `127.0.0.1:0` for the authenticated Windows desktop bridge client, provides
 * local-first + Windows-fallback TCP connections (`connectLoopback`), and lazily allocates
 * per-target-port ephemeral TCP forwarders (`forwardLoopbackUrl`) for child processes.
 */
export class WslHostBridge {
  private readonly token = randomBytes(32).toString('hex');
  private readonly relayPortsFn: () => number[];
  private readonly keepaliveMs: number;
  private readonly openTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly localDialFn: (host: string, port: number) => Socket;

  private server?: Server;
  private port?: number;
  private tunnel?: Socket;
  private keepaliveTimer?: ReturnType<typeof setInterval>;
  private awaitingPong = false;
  private nextStreamId = 1;
  private streamsOpenedCount = 0;
  private readonly streams = new Map<number, WslBridgeStream>();
  private readonly pendingOpens = new Map<number, PendingOpen>();
  private readonly forwarders = new Map<string, ForwarderEntry>();
  private readonly forwarderPorts = new Set<number>();
  private readonly forwarderPromises = new Map<string, Promise<ForwarderEntry>>();
  private readonly openSockets = new Set<Socket>();
  private readonly readyWaiters = new Set<() => void>();
  private stopped = false;

  constructor(o: WslHostBridgeOptions = {}) {
    this.relayPortsFn = o.relayPorts ?? relayPorts;
    this.keepaliveMs = o.keepaliveMs ?? DEFAULT_KEEPALIVE_MS;
    this.openTimeoutMs = o.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
    this.probeTimeoutMs = o.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.localDialFn = o.localDial ?? ((host, port) => createConnection({ host, port }));
  }

  /** Starts the authenticated loopback tunnel listener on `127.0.0.1:0`. */
  async start(): Promise<{ port: number; token: string }> {
    if (this.port !== undefined) return { port: this.port, token: this.token };
    this.stopped = false;
    const server = createServer((socket) => this.handleIncoming(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
    return { port: this.port, token: this.token };
  }

  /** Listening port of the bridge control tunnel (must be included in `relayPorts()`). */
  tunnelPort(): number | undefined {
    return this.port;
  }

  /** True iff the authenticated Windows desktop bridge client is currently connected. */
  connected(): boolean {
    return Boolean(this.tunnel && !this.tunnel.destroyed && !this.stopped);
  }

  /** True iff `port` is one of this bridge's own ephemeral forwarder ports. */
  isForwarderPort(port: number): boolean {
    return this.forwarderPorts.has(port);
  }

  /** Snapshot of all currently active ephemeral forwarder ports (blocked from browser tools). */
  activeForwarderPorts(): number[] {
    return [...this.forwarderPorts];
  }

  /** Diagnostic counters (stream opens and active streams). */
  stats(): { streamsOpened: number; activeStreams: number } {
    return { streamsOpened: this.streamsOpenedCount, activeStreams: this.streams.size };
  }

  /** Waits up to `timeoutMs` for the Windows desktop client to connect (returns immediately if already connected). */
  waitUntilConnected(timeoutMs: number): Promise<boolean> {
    if (this.connected()) return Promise.resolve(true);
    if (this.stopped || timeoutMs <= 0) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.readyWaiters.delete(onReady);
        resolve(ok);
      };
      const onReady = () => done(true);
      const timer = setTimeout(() => done(false), timeoutMs);
      timer.unref?.();
      this.readyWaiters.add(onReady);
    });
  }

  private handleIncoming(socket: Socket): void {
    if (this.stopped) {
      socket.destroy();
      return;
    }
    this.openSockets.add(socket);
    socket.once('close', () => this.openSockets.delete(socket));
    socket.setNoDelay(true);
    let handshake = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.destroy();
    }, WSL_BRIDGE_HANDSHAKE_TIMEOUT_MS);
    timer.unref?.();

    const cleanupHandshake = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onPreAuthError);
      socket.off('close', onPreAuthClose);
    };
    const onPreAuthError = () => {
      cleanupHandshake();
      socket.destroy();
    };
    const onPreAuthClose = () => {
      cleanupHandshake();
    };
    const onData = (chunk: Buffer) => {
      handshake = Buffer.concat([handshake, chunk]);
      const nl = handshake.indexOf(0x0a);
      if (nl < 0) {
        if (handshake.length > WSL_BRIDGE_HANDSHAKE_MAX_BYTES) {
          cleanupHandshake();
          socket.destroy();
        }
        return;
      }
      const line = handshake.subarray(0, nl).toString('utf8').replace(/\r$/, '');
      const rest = handshake.subarray(nl + 1);
      cleanupHandshake();
      if (!wslBridgeAuthValid(this.token, line)) {
        socket.destroy();
        return;
      }
      this.attachTunnel(socket, rest);
    };

    socket.on('data', onData);
    socket.on('error', onPreAuthError);
    socket.on('close', onPreAuthClose);
  }

  private attachTunnel(socket: Socket, initialBytes: Buffer): void {
    // Replace any previous stale tunnel cleanly.
    if (this.tunnel && this.tunnel !== socket) {
      this.detachTunnel(this.tunnel, errnoError('ECONNRESET', 'WSL host bridge reconnected'));
    }
    this.tunnel = socket;
    const decoder = new WslBridgeFrameDecoder();

    const onDisconnect = () => {
      if (this.tunnel === socket) {
        this.detachTunnel(socket, errnoError('ECONNRESET', 'WSL host bridge disconnected'));
      }
    };
    socket.on('close', onDisconnect);
    socket.on('error', () => {
      socket.destroy();
    });
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const frame of decoder.push(chunk)) this.dispatchFrame(frame.type, frame.streamId, frame.payload);
      } catch {
        socket.destroy();
      }
    });

    // Sync all active ephemeral forwarder ports to Windows immediately so Windows never loops back into them.
    for (const fwdPort of this.forwarderPorts) {
      this.sendFrame(WSL_BRIDGE_FRAME.FORBID_PORT, 0, encodeU16Payload(fwdPort));
    }

    if (this.keepaliveMs > 0) {
      if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
      this.awaitingPong = false;
      this.keepaliveTimer = setInterval(() => {
        if (this.tunnel !== socket || socket.destroyed) return;
        if (this.awaitingPong) {
          socket.destroy();
          return;
        }
        this.awaitingPong = true;
        this.sendFrame(WSL_BRIDGE_FRAME.PING, 0);
      }, this.keepaliveMs);
      this.keepaliveTimer.unref?.();
    }

    for (const wake of [...this.readyWaiters]) wake();
    this.readyWaiters.clear();

    if (initialBytes.length > 0) {
      try {
        for (const frame of decoder.push(initialBytes)) this.dispatchFrame(frame.type, frame.streamId, frame.payload);
      } catch {
        socket.destroy();
      }
    }
  }

  private detachTunnel(socket: Socket, err: Error): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = undefined;
    }
    this.awaitingPong = false;
    if (this.tunnel === socket) this.tunnel = undefined;
    if (!socket.destroyed) socket.destroy();

    for (const [id, pending] of [...this.pendingOpens]) {
      this.pendingOpens.delete(id);
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      pending.reject(err);
    }
    for (const [id, stream] of [...this.streams]) {
      this.streams.delete(id);
      stream.handleReset(err);
    }
  }

  private sendFrame(type: number, streamId: number, payload?: Buffer): boolean {
    const tunnel = this.tunnel;
    if (!tunnel || tunnel.destroyed) return false;
    try {
      tunnel.write(encodeWslBridgeFrame(type, streamId, payload));
      return true;
    } catch {
      return false;
    }
  }

  private dispatchFrame(type: number, streamId: number, payload: Buffer): void {
    if (type === WSL_BRIDGE_FRAME.PING) {
      this.sendFrame(WSL_BRIDGE_FRAME.PONG, 0);
      return;
    }
    if (type === WSL_BRIDGE_FRAME.PONG) {
      this.awaitingPong = false;
      return;
    }

    if (type === WSL_BRIDGE_FRAME.OPEN_OK) {
      const pending = this.pendingOpens.get(streamId);
      if (!pending) {
        this.sendFrame(WSL_BRIDGE_FRAME.RST, streamId);
        return;
      }
      this.pendingOpens.delete(streamId);
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      const stream = new WslBridgeStream(
        streamId,
        pending.port,
        (t, id, p) => this.sendFrame(t, id, p),
        (id, sendRst) => {
          this.streams.delete(id);
          if (sendRst) this.sendFrame(WSL_BRIDGE_FRAME.RST, id);
        },
      );
      this.streams.set(streamId, stream);
      pending.resolve(stream);
      return;
    }

    if (type === WSL_BRIDGE_FRAME.OPEN_ERR) {
      const pending = this.pendingOpens.get(streamId);
      if (!pending) return;
      this.pendingOpens.delete(streamId);
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      const code = payload.toString('utf8').trim() || 'ECONNREFUSED';
      pending.reject(errnoError(code, `connect ${code} 127.0.0.1:${pending.port} (via Windows host bridge)`));
      return;
    }

    const stream = this.streams.get(streamId);
    if (!stream) {
      // Self-healing safety net: if Windows keeps sending DATA or WINDOW for a stream WSL2 already
      // closed, reply RST so Windows immediately tears down its target socket.
      if (streamId !== 0 && (type === WSL_BRIDGE_FRAME.DATA || type === WSL_BRIDGE_FRAME.WINDOW)) {
        this.sendFrame(WSL_BRIDGE_FRAME.RST, streamId);
      }
      return;
    }
    if (type === WSL_BRIDGE_FRAME.DATA) {
      stream.handleData(payload);
    } else if (type === WSL_BRIDGE_FRAME.WINDOW) {
      const inc = decodeU32Payload(payload);
      if (inc !== undefined) stream.handleWindow(inc);
    } else if (type === WSL_BRIDGE_FRAME.FIN) {
      stream.handleFin();
    } else if (type === WSL_BRIDGE_FRAME.RST) {
      this.streams.delete(streamId);
      stream.handleReset(errnoError('ECONNRESET', 'Connection reset by Windows host target'));
    }
  }

  private ownForbiddenPorts(): Set<number> {
    const out = new Set<number>(this.relayPortsFn());
    if (this.port !== undefined) out.add(this.port);
    for (const p of this.forwarderPorts) out.add(p);
    return out;
  }

  /** Opens a tunneled TCP stream directly to Windows' loopback on `targetPort`. */
  openStream(targetPort: number, o: { familyPref?: 0 | 1; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<WslBridgeStream> {
    if (!this.connected()) return Promise.reject(errnoError('ECONNREFUSED', 'WSL host bridge is not connected'));
    if (!wslBridgePortAllowed({ port: targetPort, forbiddenPorts: this.ownForbiddenPorts() })) {
      return Promise.reject(errnoError('EFORBIDDEN', `Port ${targetPort} is not allowed through the WSL host bridge`));
    }
    if (this.streams.size + this.pendingOpens.size >= WSL_BRIDGE_MAX_STREAMS) {
      return Promise.reject(errnoError('ETOOMANY', 'Too many concurrent WSL host bridge streams'));
    }
    if (o.signal?.aborted) return Promise.reject(errnoError('ABORT_ERR', 'Connection aborted'));

    let streamId = 0;
    for (let attempts = 0; attempts < WSL_BRIDGE_MAX_STREAMS + 2; attempts++) {
      const candidate = this.nextStreamId++;
      if (this.nextStreamId >= 0x7fffffff) this.nextStreamId = 1;
      if (candidate !== 0 && !this.streams.has(candidate) && !this.pendingOpens.has(candidate)) {
        streamId = candidate;
        break;
      }
    }
    if (streamId === 0) return Promise.reject(errnoError('ETOOMANY', 'Too many concurrent WSL host bridge streams'));
    const familyPref: 0 | 1 = o.familyPref ?? 0;
    this.streamsOpenedCount++;

    return new Promise<WslBridgeStream>((resolve, reject) => {
      const timeoutMs = o.timeoutMs ?? this.openTimeoutMs;
      const timer = setTimeout(() => {
        if (!this.pendingOpens.delete(streamId)) return;
        cleanupAbort?.();
        this.sendFrame(WSL_BRIDGE_FRAME.RST, streamId);
        reject(errnoError('ETIMEDOUT', `connect ETIMEDOUT 127.0.0.1:${targetPort} (via Windows host bridge)`));
      }, timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        if (!this.pendingOpens.delete(streamId)) return;
        clearTimeout(timer);
        this.sendFrame(WSL_BRIDGE_FRAME.RST, streamId);
        reject(errnoError('ABORT_ERR', 'Connection aborted'));
      };
      let cleanupAbort: (() => void) | undefined;
      if (o.signal) {
        o.signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => o.signal?.removeEventListener('abort', onAbort);
      }

      this.pendingOpens.set(streamId, { port: targetPort, resolve, reject, timer, cleanupAbort });
      if (!this.sendFrame(WSL_BRIDGE_FRAME.OPEN, streamId, encodeOpenPayload(targetPort, familyPref))) {
        this.pendingOpens.delete(streamId);
        clearTimeout(timer);
        cleanupAbort?.();
        reject(errnoError('ECONNRESET', 'WSL host bridge disconnected'));
      }
    });
  }

  /** Candidate local dial addresses for `host`: dual-stack `['127.0.0.1', '::1']` for `localhost`, literal otherwise. */
  private localDialHosts(host: string): string[] {
    const cleanHost = host.replace(/^\[|\]$/g, '');
    const lower = cleanHost.toLowerCase();
    if (lower === 'localhost' || lower.endsWith('.localhost')) return ['127.0.0.1', '::1'];
    return [cleanHost];
  }

  /**
   * Connects to a loopback `(host, port)` locally inside WSL2 first (trying both `127.0.0.1` and
   * `::1` for `localhost`); if WSL2 refuses the connection (`ECONNREFUSED` / `EHOSTUNREACH` /
   * `ENETUNREACH` / `EADDRNOTAVAIL`) and the Windows host bridge is connected, transparently falls
   * back to Windows' loopback on `port`.
   */
  connectLoopback(host: string, port: number, o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Duplex> {
    const cleanHost = host.replace(/^\[|\]$/g, '');
    const loopback = isLoopbackHost(cleanHost);
    const isRelay = this.relayPortsFn().includes(port) || this.port === port;
    const candidates = this.localDialHosts(cleanHost);
    const familyPref: 0 | 1 = cleanHost.includes(':') ? 1 : 0;

    return new Promise<Duplex>((resolve, reject) => {
      if (o.signal?.aborted) {
        reject(errnoError('ABORT_ERR', 'Connection aborted'));
        return;
      }
      let settled = false;
      let activeLocal: Socket | undefined;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        activeLocal?.destroy();
        reject(errnoError('ABORT_ERR', 'Connection aborted'));
      };
      o.signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        o.signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const tryLocal = (idx: number) => {
        if (settled) return;
        const local = this.localDialFn(candidates[idx]!, port);
        activeLocal = local;

        const onConnect = () => {
          local.off('error', onError);
          finish(() => resolve(local));
        };

        const onError = (err: NodeJS.ErrnoException) => {
          local.off('connect', onConnect);
          local.destroy();
          if (settled) return;
          const canRetryAlt =
            idx + 1 < candidates.length &&
            Boolean(
              err.code &&
              (err.code === 'ECONNREFUSED' || err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH' || err.code === 'EADDRNOTAVAIL'),
            );
          if (canRetryAlt) {
            tryLocal(idx + 1);
            return;
          }
          finish(() => {
            if (
              wslBridgeFallbackAllowed({
                isLoopbackHost: loopback,
                isRelayPort: isRelay,
                bridgeConnected: this.connected(),
                errorCode: err.code,
              })
            ) {
              this.openStream(port, { familyPref, signal: o.signal, timeoutMs: o.timeoutMs }).then(resolve, reject);
              return;
            }
            reject(err);
          });
        };

        local.once('connect', onConnect);
        local.once('error', onError);
      };

      tryLocal(0);
    });
  }

  /** Fast local-only TCP probe inside WSL2 (tries both IPv4 & IPv6 for `localhost`). */
  private async probeLocalTcp(host: string, port: number): Promise<boolean> {
    for (const dialHost of this.localDialHosts(host)) {
      const ok = await new Promise<boolean>((resolve) => {
        const sock = this.localDialFn(dialHost, port);
        let settled = false;
        const done = (reachable: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sock.destroy();
          resolve(reachable);
        };
        const timer = setTimeout(() => done(false), this.probeTimeoutMs);
        timer.unref?.();
        sock.once('connect', () => done(true));
        sock.once('error', () => done(false));
      });
      if (ok) return true;
    }
    return false;
  }

  /** Ensures an ephemeral local TCP forwarder listening on `127.0.0.1:0` for `(targetPort, familyPref)`. */
  private async ensureForwarder(targetPort: number, familyPref: 0 | 1): Promise<ForwarderEntry> {
    const key = `${targetPort}:${familyPref}`;
    const existing = this.forwarders.get(key);
    if (existing) return existing;
    const inflight = this.forwarderPromises.get(key);
    if (inflight) return inflight;

    const creating = (async (): Promise<ForwarderEntry> => {
      if (this.stopped) throw errnoError('ECONNRESET', 'WSL host bridge stopped');
      const targetHost = familyPref === 1 ? '::1' : '127.0.0.1';
      // `allowHalfOpen: true` preserves TCP half-close (`shutdown(SHUT_WR)`) so clients that send a
      // request and immediately send FIN still receive the full response from Windows.
      const server = createServer({ allowHalfOpen: true }, (client) => {
        this.openSockets.add(client);
        client.once('close', () => this.openSockets.delete(client));
        client.setNoDelay(true);
        client.pause();
        const ac = new AbortController();
        const onPreClose = () => ac.abort();
        client.once('close', onPreClose);
        client.once('error', () => {
          ac.abort();
          client.destroy();
        });
        void this.connectLoopback(targetHost, targetPort, { signal: ac.signal }).then(
          (upstream) => {
            client.off('close', onPreClose);
            if (client.destroyed) {
              upstream.destroy();
              return;
            }
            upstream.on('error', () => client.destroy());
            client.on('error', () => upstream.destroy());
            client.on('close', (hadError) => {
              if ((hadError || !client.writableEnded) && !upstream.destroyed) upstream.destroy();
            });
            upstream.on('close', () => {
              if (!client.destroyed && !client.writableEnded) client.destroy();
            });
            client.pipe(upstream);
            upstream.pipe(client);
            client.resume();
          },
          () => {
            client.off('close', onPreClose);
            client.destroy();
          },
        );
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      if (this.stopped) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        throw errnoError('ECONNRESET', 'WSL host bridge stopped');
      }
      const fwdPort = (server.address() as AddressInfo).port;
      this.forwarderPorts.add(fwdPort);
      // Announce to Windows on the ordered TCP tunnel BEFORE returning `fwdPort`, so any subsequent
      // OPEN frame sees `fwdPort` in Windows' forbidden set.
      this.sendFrame(WSL_BRIDGE_FRAME.FORBID_PORT, 0, encodeU16Payload(fwdPort));
      const entry: ForwarderEntry = { port: fwdPort, targetPort, familyPref, server };
      this.forwarders.set(key, entry);
      return entry;
    })().finally(() => {
      this.forwarderPromises.delete(key);
    });

    this.forwarderPromises.set(key, creating);
    return creating;
  }

  /**
   * Rewrites a loopback HTTP/HTTPS URL to an ephemeral WSL2 forwarder port ONLY when:
   * - the Windows host bridge is connected,
   * - the URL targets a loopback host on a non-Relay, non-forwarder port, AND
   * - nothing is currently accepting connections on that port inside WSL2 (so services running
   *   inside WSL2 or under `networkingMode=mirrored` are untouched).
   *
   * Returns `rawUrl` unchanged in every other case.
   */
  async forwardLoopbackUrl(rawUrl: string): Promise<string> {
    if (!this.connected()) return rawUrl;
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      return rawUrl;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return rawUrl;
    if (!isLoopbackHost(u.hostname)) return rawUrl;
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (!wslBridgePortAllowed({ port, forbiddenPorts: this.ownForbiddenPorts() })) return rawUrl;
    // If a local server already listens on this port inside WSL2 (or via mirrored mode), keep original URL.
    if (await this.probeLocalTcp(u.hostname, port)) return rawUrl;
    if (!this.connected()) return rawUrl;

    const familyPref: 0 | 1 = u.hostname.includes(':') ? 1 : 0;
    const fwd = await this.ensureForwarder(port, familyPref);
    const keepLocalhost = u.protocol === 'https:' && u.hostname.toLowerCase() === 'localhost';
    u.hostname = keepLocalhost ? 'localhost' : '127.0.0.1';
    u.port = String(fwd.port);
    const rewritten = u.toString();
    // Preserve absence of trailing slash on bare origins like `http://127.0.0.1:11434`.
    if (!rawUrl.endsWith('/') && u.pathname === '/' && !u.search && !u.hash && rewritten.endsWith('/')) {
      return rewritten.slice(0, -1);
    }
    return rewritten;
  }

  /** Stops the bridge, closes all active streams, ephemeral forwarders, and the tunnel listener. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const wake of [...this.readyWaiters]) wake();
    this.readyWaiters.clear();
    if (this.tunnel) {
      this.detachTunnel(this.tunnel, errnoError('ECONNRESET', 'WSL host bridge stopped'));
    }
    for (const sock of [...this.openSockets]) sock.destroy();
    this.openSockets.clear();
    const closing: Promise<void>[] = [];
    for (const entry of this.forwarders.values()) {
      closing.push(new Promise<void>((resolve) => entry.server.close(() => resolve())));
    }
    this.forwarders.clear();
    this.forwarderPorts.clear();
    const srv = this.server;
    this.server = undefined;
    this.port = undefined;
    if (srv) {
      closing.push(new Promise<void>((resolve) => srv.close(() => resolve())));
    }
    await Promise.all(closing);
  }
}

/**
 * Builds `http.request` / `https.request` connection options that try WSL2 loopback first and
 * transparently fall back over `bridge` to Windows' loopback on `ECONNREFUSED`.
 *
 * IMPORTANT: Deliberately omits `agent` (never sets `agent: false`) because Node's `ClientRequest`
 * silently ignores `options.createConnection` when `agent: false` is passed, AND sets `defaultPort`
 * explicitly so `https://localhost/...` without an explicit port dials 443 rather than 80.
 * Passing `createConnection` without an `agent` creates a dedicated non-pooled socket per request.
 */
export function wslBridgeRequestOptions(
  protocol: 'http:' | 'https:',
  bridge: WslHostBridge,
  signal?: AbortSignal,
): Pick<ClientRequestArgs, 'defaultPort' | 'createConnection'> {
  return {
    defaultPort: protocol === 'https:' ? 443 : 80,
    createConnection: wslBridgeCreateConnection(protocol, bridge, signal),
  };
}

/**
 * Builds a `createConnection` callback for Node's `http.request` / `https.request` that tries WSL2
 * loopback first and transparently falls back over `bridge` to Windows' loopback on `ECONNREFUSED`.
 */
export function wslBridgeCreateConnection(
  protocol: 'http:' | 'https:',
  bridge: WslHostBridge,
  signal?: AbortSignal,
): NonNullable<ClientRequestArgs['createConnection']> {
  return ((options: Record<string, unknown>, oncreate?: (err: Error | null, socket?: Duplex) => void) => {
    const host = String(options.host ?? options.hostname ?? '127.0.0.1');
    const port = Number(options.port || options.defaultPort || (protocol === 'https:' ? 443 : 80));
    const reqSignal = (options.signal as AbortSignal | undefined) ?? signal;
    void bridge.connectLoopback(host, port, { signal: reqSignal }).then(
      (stream) => {
        if (protocol === 'https:') {
          const cleanHost = host.replace(/^\[|\]$/g, '');
          const servername = typeof options.servername === 'string' ? options.servername : isIP(cleanHost) ? undefined : cleanHost;
          const tlsSocket = tlsConnect({
            socket: stream,
            ...(servername ? { servername } : {}),
            ...(options.rejectUnauthorized !== undefined ? { rejectUnauthorized: Boolean(options.rejectUnauthorized) } : {}),
            ...(options.ca !== undefined ? { ca: options.ca as string | Buffer | (string | Buffer)[] } : {}),
          });
          oncreate?.(null, tlsSocket);
          return;
        }
        oncreate?.(null, stream);
      },
      (err: unknown) => {
        oncreate?.(err instanceof Error ? err : new Error(String(err)));
      },
    );
    return undefined as unknown as Duplex;
  }) as NonNullable<ClientRequestArgs['createConnection']>;
}

/** Active WSL2 loopback bridge for this server process (set in `src/server/index.ts` under WSL2 desktop mode). */
let activeBridge: WslHostBridge | undefined;

export function setWslHostBridge(bridge: WslHostBridge | undefined): void {
  activeBridge = bridge;
}

export function getWslHostBridge(): WslHostBridge | undefined {
  return activeBridge;
}
