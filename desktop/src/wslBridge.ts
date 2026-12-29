import { createConnection, type Socket } from 'node:net';
import {
  decodeOpenPayload,
  decodeU16Payload,
  decodeU32Payload,
  encodeU32Payload,
  encodeWslBridgeFrame,
  WSL_BRIDGE_FRAME,
  WSL_BRIDGE_INITIAL_WINDOW,
  WSL_BRIDGE_MAX_CHUNK_BYTES,
  WSL_BRIDGE_MAX_STREAMS,
  WSL_BRIDGE_WINDOW_STEP,
  wslBridgePortAllowed,
  WslBridgeFrameDecoder,
} from '../../src/shared/wslBridge';

/*
 * Windows-side client for the WSL2 loopback bridge (`WslBridgeClient`):
 *
 * Runs inside the Windows desktop app (`desktop/src/main.ts`) when the server runs in WSL2.
 * Connects to the server's authenticated loopback tunnel listener inside WSL2 through WSL2's
 * built-in Windows -> WSL2 `localhostForwarding`, authenticates with the per-run 256-bit token,
 * and fulfills multiplexed TCP dial requests against Windows' `127.0.0.1` / `::1`.
 *
 * Pure Node (no Electron or `src/server/*` imports) so Vitest tests it directly.
 */

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_RECONNECT_BASE_MS = 200;
const DEFAULT_RECONNECT_MAX_MS = 5_000;

interface ActiveTarget {
  streamId: number;
  socket: Socket;
  sendWindow: number;
  unackedRead: number;
  waitingDrain: boolean;
  pausedForWindow: boolean;
  pendingChunks: Buffer[];
  pendingOffset: number;
  remoteFin: boolean;
  localEnded: boolean;
  finFrameSent: boolean;
  socketClosed: boolean;
}

export interface WslBridgeClientOptions {
  /** Ephemeral bridge listener port reported by the WSL2 server (`wsl-bridge` IPC). */
  tunnelPort: number;
  /** Per-run 256-bit hex authentication token from the WSL2 server. */
  token: string;
  /** The WSL2 server's HTTP port (always forbidden as a Windows dial target to prevent loops). */
  serverPort: number;
  /** Host to connect to for the WSL2 bridge tunnel (defaults to `127.0.0.1`). */
  host?: string;
  /** Loopback IPv4 target host on Windows (defaults to `127.0.0.1`, injectable in tests). */
  targetHostV4?: string;
  /** Loopback IPv6 target host on Windows (defaults to `::1`, injectable in tests). */
  targetHostV6?: string;
  /** Additional forbidden Windows target ports. */
  forbiddenPorts?: Iterable<number>;
  /** Connect timeout for dialing a Windows loopback target (ms). */
  connectTimeoutMs?: number;
  /** Initial reconnect delay (ms) when WSL2 localhost forwarding is not ready yet. */
  reconnectBaseMs?: number;
  /** Maximum reconnect delay (ms). */
  reconnectMaxMs?: number;
  /** Diagnostic logger. */
  log?: (line: string) => void;
  /** Invoked whenever the authenticated tunnel socket connects. */
  onConnected?: () => void;
}

export class WslBridgeClient {
  private readonly host: string;
  private readonly targetHostV4: string;
  private readonly targetHostV6: string;
  private readonly connectTimeoutMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly log: (line: string) => void;
  private readonly onConnected?: () => void;
  private readonly forbiddenPorts: Set<number>;

  private tunnel?: Socket;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private stableTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private stopped = false;
  private readonly streams = new Map<number, ActiveTarget>();
  private readonly pendingDials = new Map<number, () => void>();

  constructor(private readonly o: WslBridgeClientOptions) {
    this.host = o.host ?? '127.0.0.1';
    this.targetHostV4 = o.targetHostV4 ?? '127.0.0.1';
    this.targetHostV6 = o.targetHostV6 ?? '::1';
    this.connectTimeoutMs = o.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.reconnectBaseMs = o.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = o.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.log = o.log ?? (() => {});
    this.onConnected = o.onConnected;
    this.forbiddenPorts = new Set<number>([o.serverPort, o.tunnelPort, ...(o.forbiddenPorts ?? [])]);
  }

  /** Begins maintaining the authenticated tunnel connection to the WSL2 server. */
  start(): void {
    if (this.stopped || this.tunnel || this.reconnectTimer) return;
    this.connectTunnel();
  }

  /** Current count of active target streams (for diagnostics and leak-free tests). */
  activeStreamCount(): number {
    return this.streams.size + this.pendingDials.size;
  }

  /** Stops the bridge client, closes all active Windows target sockets, and cancels reconnects. */
  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
    }
    this.cleanupStreams();
    if (this.tunnel) {
      const sock = this.tunnel;
      this.tunnel = undefined;
      sock.destroy();
    }
  }

  private connectTunnel(): void {
    if (this.stopped) return;
    const sock = createConnection({ host: this.host, port: this.o.tunnelPort });
    this.tunnel = sock;
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 15_000);
    const decoder = new WslBridgeFrameDecoder();
    let connectedOnce = false;

    sock.once('connect', () => {
      if (this.stopped || this.tunnel !== sock) {
        sock.destroy();
        return;
      }
      connectedOnce = true;
      sock.write(`${this.o.token}\n`);
      // Only reset exponential backoff once the authenticated tunnel stays open or receives a valid frame.
      if (this.stableTimer) clearTimeout(this.stableTimer);
      this.stableTimer = setTimeout(() => {
        this.stableTimer = undefined;
        if (this.tunnel === sock && !sock.destroyed) this.reconnectAttempts = 0;
      }, 2_000);
      this.stableTimer.unref?.();
      this.onConnected?.();
    });

    sock.on('data', (chunk: Buffer) => {
      try {
        const frames = decoder.push(chunk);
        if (frames.length > 0) this.reconnectAttempts = 0;
        for (const frame of frames) this.handleFrame(frame.type, frame.streamId, frame.payload);
      } catch {
        sock.destroy();
      }
    });

    sock.on('error', () => {
      // Handled by `close` below; never emit uncaught socket error.
    });

    sock.on('close', () => {
      if (this.stableTimer) {
        clearTimeout(this.stableTimer);
        this.stableTimer = undefined;
      }
      if (this.tunnel === sock) this.tunnel = undefined;
      this.cleanupStreams();
      if (this.stopped) return;
      if (connectedOnce) this.log('[app] WSL2 loopback bridge disconnected; reconnecting');
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** Math.min(this.reconnectAttempts, 5));
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connectTunnel();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private cleanupStreams(): void {
    for (const cancel of [...this.pendingDials.values()]) cancel();
    this.pendingDials.clear();
    for (const target of [...this.streams.values()]) {
      target.socket.destroy();
    }
    this.streams.clear();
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

  private handleFrame(type: number, streamId: number, payload: Buffer): void {
    if (type === WSL_BRIDGE_FRAME.PING) {
      this.sendFrame(WSL_BRIDGE_FRAME.PONG, 0);
      return;
    }
    if (type === WSL_BRIDGE_FRAME.PONG) return;

    if (type === WSL_BRIDGE_FRAME.FORBID_PORT) {
      const port = decodeU16Payload(payload);
      if (port !== undefined) this.forbiddenPorts.add(port);
      return;
    }

    if (type === WSL_BRIDGE_FRAME.OPEN) {
      this.handleOpen(streamId, payload);
      return;
    }

    if (type === WSL_BRIDGE_FRAME.RST) {
      const cancel = this.pendingDials.get(streamId);
      if (cancel) {
        this.pendingDials.delete(streamId);
        cancel();
        return;
      }
      const target = this.streams.get(streamId);
      if (target) {
        this.streams.delete(streamId);
        target.socket.destroy();
      }
      return;
    }

    const target = this.streams.get(streamId);
    if (!target) return;

    if (type === WSL_BRIDGE_FRAME.DATA) {
      if (payload.length === 0 || target.socket.destroyed) return;
      const ok = target.socket.write(payload);
      target.unackedRead += payload.length;
      if (ok) {
        this.flushWindow(target);
      } else if (!target.waitingDrain) {
        target.waitingDrain = true;
        target.socket.once('drain', () => {
          target.waitingDrain = false;
          if (!target.socket.destroyed && target.unackedRead > 0) {
            const inc = target.unackedRead;
            target.unackedRead = 0;
            this.sendFrame(WSL_BRIDGE_FRAME.WINDOW, target.streamId, encodeU32Payload(inc));
          }
        });
      }
    } else if (type === WSL_BRIDGE_FRAME.WINDOW) {
      const inc = decodeU32Payload(payload);
      if (inc !== undefined && inc > 0) {
        target.sendWindow += inc;
        this.drainTargetOutbound(target);
      }
    } else if (type === WSL_BRIDGE_FRAME.FIN) {
      target.remoteFin = true;
      if (!target.socket.destroyed) target.socket.end();
    }
  }

  private flushWindow(target: ActiveTarget): void {
    if (target.socket.destroyed || target.unackedRead < WSL_BRIDGE_WINDOW_STEP) return;
    const inc = target.unackedRead;
    target.unackedRead = 0;
    this.sendFrame(WSL_BRIDGE_FRAME.WINDOW, target.streamId, encodeU32Payload(inc));
  }

  private handleOpen(streamId: number, payload: Buffer): void {
    if (streamId === 0 || this.streams.has(streamId) || this.pendingDials.has(streamId)) {
      this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from('EINVAL', 'utf8'));
      return;
    }
    const parsed = decodeOpenPayload(payload);
    if (!parsed) {
      this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from('EINVAL', 'utf8'));
      return;
    }
    if (!wslBridgePortAllowed({ port: parsed.port, forbiddenPorts: this.forbiddenPorts })) {
      this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from('EFORBIDDEN', 'utf8'));
      return;
    }
    if (this.streams.size + this.pendingDials.size >= WSL_BRIDGE_MAX_STREAMS) {
      this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from('ETOOMANY', 'utf8'));
      return;
    }

    const hosts: string[] =
      parsed.familyPref === 1
        ? [this.targetHostV6, ...(this.targetHostV4 !== this.targetHostV6 ? [this.targetHostV4] : [])]
        : [this.targetHostV4, ...(this.targetHostV6 !== this.targetHostV4 ? [this.targetHostV6] : [])];

    let cancelled = false;
    let activeSock: Socket | undefined;
    const timer = setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      this.pendingDials.delete(streamId);
      activeSock?.destroy();
      this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from('ETIMEDOUT', 'utf8'));
    }, this.connectTimeoutMs);
    timer.unref?.();

    this.pendingDials.set(streamId, () => {
      cancelled = true;
      clearTimeout(timer);
      activeSock?.destroy();
    });

    const tryHost = (idx: number, lastCode: string) => {
      if (cancelled) return;
      if (idx >= hosts.length) {
        cancelled = true;
        clearTimeout(timer);
        this.pendingDials.delete(streamId);
        this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from(lastCode || 'ECONNREFUSED', 'utf8'));
        return;
      }
      const sock = createConnection({ host: hosts[idx]!, port: parsed.port });
      activeSock = sock;
      sock.setNoDelay(true);

      const onConnect = () => {
        if (cancelled) {
          sock.destroy();
          return;
        }
        cancelled = true;
        clearTimeout(timer);
        this.pendingDials.delete(streamId);
        sock.off('error', onError);
        this.attachTarget(streamId, sock);
      };
      const onError = (err: NodeJS.ErrnoException) => {
        sock.off('connect', onConnect);
        sock.destroy();
        if (cancelled) return;
        const code = err.code || 'ECONNREFUSED';
        if (code === 'ECONNREFUSED' || code === 'EADDRNOTAVAIL' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
          tryHost(idx + 1, code);
        } else {
          cancelled = true;
          clearTimeout(timer);
          this.pendingDials.delete(streamId);
          this.sendFrame(WSL_BRIDGE_FRAME.OPEN_ERR, streamId, Buffer.from(code, 'utf8'));
        }
      };

      sock.once('connect', onConnect);
      sock.once('error', onError);
    };

    tryHost(0, 'ECONNREFUSED');
  }

  private attachTarget(streamId: number, socket: Socket): void {
    const target: ActiveTarget = {
      streamId,
      socket,
      sendWindow: WSL_BRIDGE_INITIAL_WINDOW,
      unackedRead: 0,
      waitingDrain: false,
      pausedForWindow: false,
      pendingChunks: [],
      pendingOffset: 0,
      remoteFin: false,
      localEnded: false,
      finFrameSent: false,
      socketClosed: false,
    };
    this.streams.set(streamId, target);
    if (!this.sendFrame(WSL_BRIDGE_FRAME.OPEN_OK, streamId)) {
      this.streams.delete(streamId);
      socket.destroy();
      return;
    }

    socket.on('data', (chunk: Buffer) => {
      if (chunk.length === 0) return;
      target.pendingChunks.push(chunk);
      this.drainTargetOutbound(target);
    });

    socket.on('end', () => {
      target.localEnded = true;
      this.drainTargetOutbound(target);
    });

    socket.on('error', () => {
      if (this.streams.delete(streamId)) {
        this.sendFrame(WSL_BRIDGE_FRAME.RST, streamId);
      }
      socket.destroy();
    });

    socket.on('close', (hadError) => {
      target.socketClosed = true;
      if (hadError || !target.localEnded) {
        if (this.streams.delete(streamId)) this.sendFrame(WSL_BRIDGE_FRAME.RST, streamId);
        return;
      }
      if (target.pendingChunks.length === 0) {
        if (!target.finFrameSent) {
          target.finFrameSent = true;
          this.sendFrame(WSL_BRIDGE_FRAME.FIN, streamId);
        }
        this.streams.delete(streamId);
      }
    });
  }

  private drainTargetOutbound(target: ActiveTarget): void {
    while (target.pendingChunks.length > 0 && target.sendWindow > 0) {
      const head = target.pendingChunks[0]!;
      const available = head.length - target.pendingOffset;
      const take = Math.min(WSL_BRIDGE_MAX_CHUNK_BYTES, target.sendWindow, available);
      const slice = head.subarray(target.pendingOffset, target.pendingOffset + take);
      if (!this.sendFrame(WSL_BRIDGE_FRAME.DATA, target.streamId, slice)) {
        this.streams.delete(target.streamId);
        target.socket.destroy();
        return;
      }
      target.sendWindow -= take;
      target.pendingOffset += take;
      if (target.pendingOffset >= head.length) {
        target.pendingChunks.shift();
        target.pendingOffset = 0;
      }
    }

    if (target.pendingChunks.length > 0 && target.sendWindow <= 0) {
      if (!target.pausedForWindow && !target.socket.destroyed) {
        target.pausedForWindow = true;
        target.socket.pause();
      }
    } else if (target.pendingChunks.length === 0) {
      if (target.pausedForWindow && !target.socket.destroyed) {
        target.pausedForWindow = false;
        target.socket.resume();
      }
      if (target.localEnded && !target.finFrameSent && this.streams.has(target.streamId)) {
        target.finFrameSent = true;
        this.sendFrame(WSL_BRIDGE_FRAME.FIN, target.streamId);
      }
      if (target.socketClosed) {
        this.streams.delete(target.streamId);
      }
    }
  }
}
