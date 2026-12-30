import { timingSafeEqual } from 'node:crypto';

/*
 * Wire protocol and pure security gates for the Windows desktop WSL2 loopback bridge.
 *
 * When the Windows desktop app runs Harness Relay's server inside WSL2 under WSL's default NAT
 * networking mode, `127.0.0.1:<port>` inside WSL2 refers to the WSL2 VM itself and cannot reach
 * local model servers (llama.cpp, Ollama, LM Studio, vLLM...) or HTTP MCP servers bound to
 * Windows' loopback. The desktop app on Windows connects into WSL2 over WSL2's built-in
 * Windows -> WSL2 localhost forwarding to a per-run authenticated bridge listener, multiplexing
 * on-demand TCP connections to Windows' loopback with credit-based flow control.
 *
 * Pure Node (no Electron or `src/server/*` imports) so both `desktop/` and `src/server/` share it.
 */

/** Binary frame header size: `[u8 type][u32be streamId][u32be length]`. */
export const WSL_BRIDGE_HEADER_BYTES = 9;

/** Maximum payload bytes accepted in a single frame (bounds memory per frame). */
export const WSL_BRIDGE_MAX_FRAME_BYTES = 64 * 1024;

/** Maximum DATA chunk written per frame. */
export const WSL_BRIDGE_MAX_CHUNK_BYTES = 32 * 1024;

/** Initial per-stream receive credit window (bytes) for backpressure. */
export const WSL_BRIDGE_INITIAL_WINDOW = 256 * 1024;

/** Send a WINDOW credit update once this many received bytes have been accepted downstream. */
export const WSL_BRIDGE_WINDOW_STEP = 64 * 1024;

/** Maximum simultaneous tunneled TCP streams per bridge session. */
export const WSL_BRIDGE_MAX_STREAMS = 256;

/** Exact length of the hex-encoded 32-byte per-run authentication token. */
export const WSL_BRIDGE_TOKEN_HEX_LENGTH = 64;

/** Maximum bytes buffered during the initial token handshake before rejecting. */
export const WSL_BRIDGE_HANDSHAKE_MAX_BYTES = 128;

/** Handshake timeout (ms) for an incoming connection to the WSL2 bridge listener. */
export const WSL_BRIDGE_HANDSHAKE_TIMEOUT_MS = 5_000;

/** Frame type codes for the multiplexed TCP bridge. */
export const WSL_BRIDGE_FRAME = {
  /** WSL2 -> Windows: open a TCP connection to Windows loopback `[u16be port][u8 familyPref]`. */
  OPEN: 0x01,
  /** Windows -> WSL2: target connection established. */
  OPEN_OK: 0x02,
  /** Windows -> WSL2: target connection failed; UTF-8 errno code in payload. */
  OPEN_ERR: 0x03,
  /** Bidirectional: stream payload bytes. */
  DATA: 0x04,
  /** Bidirectional: flow-control credit update `[u32be increment]`. */
  WINDOW: 0x05,
  /** Bidirectional: graceful half-close (write side ended). */
  FIN: 0x06,
  /** Bidirectional: immediate abort / reset. */
  RST: 0x07,
  /** WSL2 -> Windows (streamId=0): register an ephemeral WSL2 forwarder port as forbidden `[u16be port]`. */
  FORBID_PORT: 0x08,
  /** Bidirectional (streamId=0): keepalive ping. */
  PING: 0x09,
  /** Bidirectional (streamId=0): keepalive pong. */
  PONG: 0x0a,
} as const;

export interface WslBridgeFrame {
  type: number;
  streamId: number;
  payload: Buffer;
}

/**
 * Windows OS RPC / NetBIOS / SMB / RDP / WinRM ports that no local AI model server, MCP server,
 * or dev HTTP endpoint legitimately uses — refused as defense-in-depth on the Windows bridge side.
 */
export const BLOCKED_WINDOWS_SYSTEM_PORTS: ReadonlySet<number> = new Set([135, 139, 445, 3389, 5985, 5986]);

/** Errno codes on a direct local WSL2 loopback dial that justify falling back to the Windows host bridge. */
export const WSL_BRIDGE_UNREACHABLE_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL']);

/**
 * Single port-admission gate enforced by the Windows bridge client before dialing Windows loopback:
 * - Must be a valid TCP port integer in `1..65535`.
 * - Must never be a blocked Windows system service port (`BLOCKED_WINDOWS_SYSTEM_PORTS`).
 * - Must never be in `forbiddenPorts` (which always includes the WSL2 Relay server port, the bridge
 *   control tunnel port, and every active ephemeral WSL2 forwarder port so Windows can never dial
 *   back into WSL2 through `localhostForwarding` and create a loop).
 */
export function wslBridgePortAllowed(o: { port: number; forbiddenPorts: ReadonlySet<number> }): boolean {
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) return false;
  if (BLOCKED_WINDOWS_SYSTEM_PORTS.has(o.port)) return false;
  if (o.forbiddenPorts.has(o.port)) return false;
  return true;
}

/**
 * Constant-time validation of the per-run 256-bit hex token sent on bridge connect.
 * Rejects any non-hex or wrong-length token without leaking timing information.
 */
export function wslBridgeAuthValid(expectedToken: string, receivedToken: string): boolean {
  if (expectedToken.length !== WSL_BRIDGE_TOKEN_HEX_LENGTH || receivedToken.length !== WSL_BRIDGE_TOKEN_HEX_LENGTH) {
    return false;
  }
  if (!/^[0-9a-f]{64}$/.test(expectedToken) || !/^[0-9a-f]{64}$/.test(receivedToken)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(expectedToken, 'ascii'), Buffer.from(receivedToken, 'ascii'));
}

/**
 * Single fallback decision gate on the WSL2 server side:
 * falls back to the Windows host bridge ONLY when targeting a strictly loopback host on a
 * non-Relay port while the authenticated Windows bridge is connected and the local WSL2 connection
 * failed with a local-unreachable errno (`ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`, `EADDRNOTAVAIL`).
 */
export function wslBridgeFallbackAllowed(o: {
  isLoopbackHost: boolean;
  isRelayPort: boolean;
  bridgeConnected: boolean;
  errorCode?: string;
}): boolean {
  if (!o.isLoopbackHost || o.isRelayPort || !o.bridgeConnected) return false;
  return Boolean(o.errorCode && WSL_BRIDGE_UNREACHABLE_CODES.has(o.errorCode));
}

/** Encodes a single bridge frame into a newly allocated Buffer. */
export function encodeWslBridgeFrame(type: number, streamId: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  if (payload.length > WSL_BRIDGE_MAX_FRAME_BYTES) {
    throw new RangeError(`WSL bridge frame payload too large (${payload.length} > ${WSL_BRIDGE_MAX_FRAME_BYTES})`);
  }
  const buf = Buffer.allocUnsafe(WSL_BRIDGE_HEADER_BYTES + payload.length);
  buf.writeUInt8(type, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  buf.writeUInt32BE(payload.length >>> 0, 5);
  if (payload.length > 0) payload.copy(buf, WSL_BRIDGE_HEADER_BYTES);
  return buf;
}

/** Encodes an OPEN frame payload: `[u16be port][u8 familyPref]` (`0` = IPv4 first, `1` = IPv6 first). */
export function encodeOpenPayload(port: number, familyPref: 0 | 1 = 0): Buffer {
  const buf = Buffer.allocUnsafe(3);
  buf.writeUInt16BE(port, 0);
  buf.writeUInt8(familyPref, 2);
  return buf;
}

/** Decodes an OPEN frame payload; returns undefined if malformed. */
export function decodeOpenPayload(payload: Buffer): { port: number; familyPref: 0 | 1 } | undefined {
  if (payload.length !== 3) return undefined;
  const port = payload.readUInt16BE(0);
  const fam = payload.readUInt8(2);
  if (port < 1 || port > 65535 || (fam !== 0 && fam !== 1)) return undefined;
  return { port, familyPref: fam };
}

/** Encodes a u32be payload (used for WINDOW credit increments). */
export function encodeU32Payload(value: number): Buffer {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32BE(value >>> 0, 0);
  return buf;
}

/** Decodes a u32be payload; returns undefined if malformed. */
export function decodeU32Payload(payload: Buffer): number | undefined {
  if (payload.length !== 4) return undefined;
  return payload.readUInt32BE(0);
}

/** Encodes a u16be payload (used for FORBID_PORT). */
export function encodeU16Payload(value: number): Buffer {
  const buf = Buffer.allocUnsafe(2);
  buf.writeUInt16BE(value & 0xffff, 0);
  return buf;
}

/** Decodes a u16be payload; returns undefined if malformed. */
export function decodeU16Payload(payload: Buffer): number | undefined {
  if (payload.length !== 2) return undefined;
  const port = payload.readUInt16BE(0);
  return port >= 1 && port <= 65535 ? port : undefined;
}

/**
 * Incremental frame decoder for the multiplexed binary bridge stream.
 * Rejects any frame declaring a payload larger than `maxFrameBytes` so a corrupt or hostile peer
 * cannot exhaust memory.
 */
export class WslBridgeFrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;

  constructor(private readonly maxFrameBytes = WSL_BRIDGE_MAX_FRAME_BYTES) {}

  /** Feeds raw bytes and returns all complete frames decoded so far (throws on oversized frame). */
  push(chunk: Buffer): WslBridgeFrame[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.buffered += chunk.length;
    }
    const frames: WslBridgeFrame[] = [];
    while (this.buffered >= WSL_BRIDGE_HEADER_BYTES) {
      const header = this.peek(WSL_BRIDGE_HEADER_BYTES);
      const type = header.readUInt8(0);
      const streamId = header.readUInt32BE(1);
      const length = header.readUInt32BE(5);
      if (length > this.maxFrameBytes) {
        throw new RangeError(`WSL bridge frame exceeds limit (${length} > ${this.maxFrameBytes})`);
      }
      const total = WSL_BRIDGE_HEADER_BYTES + length;
      if (this.buffered < total) break;
      const full = this.consume(total);
      frames.push({
        type,
        streamId,
        payload: length > 0 ? full.subarray(WSL_BRIDGE_HEADER_BYTES) : Buffer.alloc(0),
      });
    }
    return frames;
  }

  private peek(n: number): Buffer {
    if (this.chunks[0]!.length >= n) return this.chunks[0]!.subarray(0, n);
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    for (const c of this.chunks) {
      const take = Math.min(n - offset, c.length);
      c.copy(out, offset, 0, take);
      offset += take;
      if (offset === n) break;
    }
    return out;
  }

  private consume(n: number): Buffer {
    this.buffered -= n;
    const first = this.chunks[0]!;
    if (first.length === n) {
      this.chunks.shift();
      return first;
    }
    if (first.length > n) {
      this.chunks[0] = first.subarray(n);
      return first.subarray(0, n);
    }
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    while (offset < n) {
      const c = this.chunks[0]!;
      const need = n - offset;
      if (c.length <= need) {
        c.copy(out, offset);
        offset += c.length;
        this.chunks.shift();
      } else {
        c.copy(out, offset, 0, need);
        this.chunks[0] = c.subarray(need);
        offset += need;
      }
    }
    return out;
  }
}
