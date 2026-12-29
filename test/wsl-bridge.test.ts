import { createHash, randomBytes } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from 'node:https';
import { createRequire } from 'node:module';
import { createConnection, createServer as createNetServer, Socket, type AddressInfo, type Server as NetServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BLOCKED_WINDOWS_SYSTEM_PORTS,
  decodeOpenPayload,
  decodeU16Payload,
  decodeU32Payload,
  encodeOpenPayload,
  encodeU16Payload,
  encodeU32Payload,
  encodeWslBridgeFrame,
  WSL_BRIDGE_FRAME,
  WSL_BRIDGE_MAX_FRAME_BYTES,
  wslBridgeAuthValid,
  wslBridgeFallbackAllowed,
  wslBridgePortAllowed,
  WslBridgeFrameDecoder,
} from '../src/shared/wslBridge';
import { WslBridgeClient } from '../desktop/src/wslBridge';
import { listEndpointModels, verifyEndpointModels } from '../src/server/endpointModels';
import { LlmCostProxy } from '../src/server/llmCostProxy';
import { LocalMemoryEmbeddings } from '../src/server/memoryEmbeddings';
import { pinnedSend } from '../src/server/oauth/net';
import { OllamaManager } from '../src/server/ollama';
import { noteBridgePort, relayPorts } from '../src/server/relaySandbox';
import { newEnoughOnly } from '../src/server/agents/index';
import type { AgentRunner, RunOptions, RunResult } from '../src/server/agents/types';
import { getWslHostBridge, setWslHostBridge, wslBridgeRequestOptions, WslHostBridge } from '../src/server/wslHostBridge';

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  setWslHostBridge(undefined);
  noteBridgePort(undefined);
  while (cleanup.length) {
    const fn = cleanup.pop()!;
    await fn();
  }
});

function closeServer(srv: HttpServer | HttpsServer | NetServer): Promise<void> {
  return new Promise((resolve) => {
    if ('closeAllConnections' in srv && typeof srv.closeAllConnections === 'function') {
      srv.closeAllConnections();
    }
    srv.close(() => resolve());
  });
}

function listen<T extends HttpServer | HttpsServer | NetServer>(srv: T): Promise<number> {
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve((srv.address() as AddressInfo).port);
    });
  });
}

/** Creates a dialer that always fails with `ECONNREFUSED` without touching the OS network stack. */
function alwaysRefusedLocalDial(): (host: string, port: number) => Socket {
  return (host, port) => {
    const fake = new Socket();
    queueMicrotask(() => {
      const err = Object.assign(new Error(`connect ECONNREFUSED ${host}:${port}`), { code: 'ECONNREFUSED' });
      fake.emit('error', err);
    });
    return fake;
  };
}

/** Generates a temporary self-signed certificate for `127.0.0.1` and `localhost` for HTTPS bridge tests. */
function selfSignedLocalCert(): { cert: string; key: string } {
  const req = createRequire(import.meta.url);
  const forge = req('node-forge') as {
    pki: {
      rsa: { generateKeyPair(bits: number): { publicKey: unknown; privateKey: unknown } };
      createCertificate(): {
        publicKey: unknown;
        serialNumber: string;
        validity: { notBefore: Date; notAfter: Date };
        setSubject(attrs: unknown[]): void;
        setIssuer(attrs: unknown[]): void;
        setExtensions(exts: unknown[]): void;
        sign(key: unknown, md: unknown): void;
      };
      certificateToPem(cert: unknown): string;
      privateKeyToPem(key: unknown): string;
    };
    md: { sha256: { create(): unknown } };
  };
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const attrs = [{ name: 'commonName', value: 'localhost' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    {
      name: 'subjectAltName',
      altNames: [
        { type: 2, value: 'localhost' },
        { type: 7, ip: '127.0.0.1' },
      ],
    },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    cert: forge.pki.certificateToPem(cert),
    key: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

async function startBridgePair(
  o: {
    serverPort?: number;
    localDial?: (host: string, port: number) => Socket;
    relayPorts?: () => number[];
  } = {},
) {
  const bridge = new WslHostBridge({
    keepaliveMs: 0,
    ...(o.localDial ? { localDial: o.localDial } : {}),
    ...(o.relayPorts ? { relayPorts: o.relayPorts } : {}),
  });
  const info = await bridge.start();
  const client = new WslBridgeClient({
    tunnelPort: info.port,
    token: info.token,
    serverPort: o.serverPort ?? 8787,
    reconnectBaseMs: 25,
    reconnectMaxMs: 100,
  });
  client.start();
  const ready = await bridge.waitUntilConnected(3000);
  expect(ready).toBe(true);
  cleanup.push(async () => {
    client.stop();
    await bridge.stop();
  });
  return { bridge, client, info };
}

describe('WSL2 loopback bridge wire protocol & security gates', () => {
  it('encodes and decodes frames across fragmented and coalesced chunks', () => {
    const f1 = encodeWslBridgeFrame(WSL_BRIDGE_FRAME.OPEN, 7, encodeOpenPayload(8090, 0));
    const f2 = encodeWslBridgeFrame(WSL_BRIDGE_FRAME.DATA, 7, Buffer.from('hello world', 'utf8'));
    const f3 = encodeWslBridgeFrame(WSL_BRIDGE_FRAME.WINDOW, 7, encodeU32Payload(65536));
    const f4 = encodeWslBridgeFrame(WSL_BRIDGE_FRAME.FORBID_PORT, 0, encodeU16Payload(51234));
    const combined = Buffer.concat([f1, f2, f3, f4]);

    const decoder = new WslBridgeFrameDecoder();
    const out = [];
    // Feed 3 bytes at a time to test header/payload splits across chunk boundaries.
    for (let i = 0; i < combined.length; i += 3) {
      out.push(...decoder.push(combined.subarray(i, i + 3)));
    }
    expect(out).toHaveLength(4);
    expect(out[0]!.type).toBe(WSL_BRIDGE_FRAME.OPEN);
    expect(out[0]!.streamId).toBe(7);
    expect(decodeOpenPayload(out[0]!.payload)).toEqual({ port: 8090, familyPref: 0 });
    expect(out[1]!.payload.toString('utf8')).toBe('hello world');
    expect(decodeU32Payload(out[2]!.payload)).toBe(65536);
    expect(decodeU16Payload(out[3]!.payload)).toBe(51234);
  });

  it('rejects frames exceeding WSL_BRIDGE_MAX_FRAME_BYTES', () => {
    const badHeader = Buffer.alloc(9);
    badHeader.writeUInt8(WSL_BRIDGE_FRAME.DATA, 0);
    badHeader.writeUInt32BE(1, 1);
    badHeader.writeUInt32BE(WSL_BRIDGE_MAX_FRAME_BYTES + 1, 5);
    const decoder = new WslBridgeFrameDecoder();
    expect(() => decoder.push(badHeader)).toThrow(RangeError);
  });

  it('validates 256-bit hex tokens in constant time', () => {
    const token = randomBytes(32).toString('hex');
    const other = randomBytes(32).toString('hex');
    expect(wslBridgeAuthValid(token, token)).toBe(true);
    expect(wslBridgeAuthValid(token, other)).toBe(false);
    expect(wslBridgeAuthValid(token, token.toUpperCase())).toBe(false);
    expect(wslBridgeAuthValid(token, token.slice(0, 63))).toBe(false);
    expect(wslBridgeAuthValid(token, `${token}0`)).toBe(false);
    expect(wslBridgeAuthValid(token, 'z'.repeat(64))).toBe(false);
  });

  it('enforces port admission rules (valid range, blocked Windows system ports, forbidden loop ports)', () => {
    const forbidden = new Set([8787, 41234]);
    expect(wslBridgePortAllowed({ port: 8090, forbiddenPorts: forbidden })).toBe(true);
    expect(wslBridgePortAllowed({ port: 11434, forbiddenPorts: forbidden })).toBe(true);
    expect(wslBridgePortAllowed({ port: 0, forbiddenPorts: forbidden })).toBe(false);
    expect(wslBridgePortAllowed({ port: -1, forbiddenPorts: forbidden })).toBe(false);
    expect(wslBridgePortAllowed({ port: 65536, forbiddenPorts: forbidden })).toBe(false);
    expect(wslBridgePortAllowed({ port: 8090.5, forbiddenPorts: forbidden })).toBe(false);
    expect(wslBridgePortAllowed({ port: 8787, forbiddenPorts: forbidden })).toBe(false);
    expect(wslBridgePortAllowed({ port: 41234, forbiddenPorts: forbidden })).toBe(false);
    for (const p of BLOCKED_WINDOWS_SYSTEM_PORTS) {
      expect(wslBridgePortAllowed({ port: p, forbiddenPorts: new Set() })).toBe(false);
    }
  });

  it('enforces fallback admission rules', () => {
    expect(wslBridgeFallbackAllowed({ isLoopbackHost: true, isRelayPort: false, bridgeConnected: true, errorCode: 'ECONNREFUSED' })).toBe(
      true,
    );
    expect(wslBridgeFallbackAllowed({ isLoopbackHost: false, isRelayPort: false, bridgeConnected: true, errorCode: 'ECONNREFUSED' })).toBe(
      false,
    );
    expect(wslBridgeFallbackAllowed({ isLoopbackHost: true, isRelayPort: true, bridgeConnected: true, errorCode: 'ECONNREFUSED' })).toBe(
      false,
    );
    expect(wslBridgeFallbackAllowed({ isLoopbackHost: true, isRelayPort: false, bridgeConnected: false, errorCode: 'ECONNREFUSED' })).toBe(
      false,
    );
    expect(wslBridgeFallbackAllowed({ isLoopbackHost: true, isRelayPort: false, bridgeConnected: true, errorCode: 'ETIMEDOUT' })).toBe(
      false,
    );
  });

  it('registers tunnelPort in relayPorts() via noteBridgePort()', () => {
    noteBridgePort(45123);
    expect(relayPorts()).toContain(45123);
    noteBridgePort(undefined);
    expect(relayPorts()).not.toContain(45123);
  });
});

describe('WslHostBridge + WslBridgeClient end-to-end integration', () => {
  it('rejects unauthenticated, wrong-token, and oversized handshakes', async () => {
    const bridge = new WslHostBridge({ keepaliveMs: 0 });
    const info = await bridge.start();
    cleanup.push(() => bridge.stop());

    // Wrong token
    await new Promise<void>((resolve) => {
      const sock = createConnection({ host: '127.0.0.1', port: info.port });
      sock.on('connect', () => sock.write(`${'0'.repeat(64)}\n`));
      sock.on('close', () => resolve());
      sock.on('error', () => {});
    });
    expect(bridge.connected()).toBe(false);

    // Oversized handshake without newline
    await new Promise<void>((resolve) => {
      const sock = createConnection({ host: '127.0.0.1', port: info.port });
      sock.on('connect', () => sock.write('a'.repeat(256)));
      sock.on('close', () => resolve());
      sock.on('error', () => {});
    });
    expect(bridge.connected()).toBe(false);
  });

  it('prefers direct local WSL2 connections and never touches the tunnel when local succeeds', async () => {
    const localSrv = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('from-wsl-local');
    });
    const localPort = await listen(localSrv);
    cleanup.push(() => closeServer(localSrv));

    // Bridge client has localPort forbidden — so if tunnel were used, it would fail with EFORBIDDEN!
    const bridge = new WslHostBridge({ keepaliveMs: 0 });
    const info = await bridge.start();
    const client = new WslBridgeClient({
      tunnelPort: info.port,
      token: info.token,
      serverPort: 8787,
      forbiddenPorts: [localPort],
    });
    client.start();
    expect(await bridge.waitUntilConnected(3000)).toBe(true);
    cleanup.push(async () => {
      client.stop();
      await bridge.stop();
    });

    // forwardLoopbackUrl leaves original URL untouched when local port listens.
    const url = `http://127.0.0.1:${localPort}/v1`;
    expect(await bridge.forwardLoopbackUrl(url)).toBe(url);

    // pinnedSend succeeds locally without invoking the tunnel.
    setWslHostBridge(bridge);
    const res = await pinnedSend(new URL(url), { method: 'GET', headers: {}, timeoutMs: 5000 }, undefined);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('from-wsl-local');
    expect(bridge.stats().streamsOpened).toBe(0);
  });

  it('bridges listEndpointModels() and verifyEndpointModels() through WslHostBridge on ECONNREFUSED', async () => {
    const mockWindowsModel = createHttpServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'qwen-local', meta: { n_ctx: 32768 } },
              { id: 'glimmer', max_model_len: 16384 },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const modelPort = await listen(mockWindowsModel);
    cleanup.push(() => closeServer(mockWindowsModel));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    setWslHostBridge(bridge);
    expect(getWslHostBridge()).toBe(bridge);

    const baseUrl = `http://127.0.0.1:${modelPort}/v1`;
    const models = await listEndpointModels(baseUrl);
    expect(models).toEqual(['qwen-local', 'glimmer']);
    expect(bridge.stats().streamsOpened).toBe(1);

    const limits = await verifyEndpointModels(baseUrl, null, ['qwen-local', 'glimmer']);
    expect(limits).toEqual({
      'qwen-local': { context: 32768 },
      glimmer: { context: 16384 },
    });
    expect(bridge.stats().streamsOpened).toBe(2);
  });

  it('bridges LlmCostProxy SSE streaming requests through WslHostBridge and preserves the original Host header', async () => {
    let seenHost = '';
    const mockWindowsModel = createHttpServer((req, res) => {
      seenHost = String(req.headers.host ?? '');
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"355"}}]}\n\n');
        res.write('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const modelPort = await listen(mockWindowsModel);
    cleanup.push(() => closeServer(mockWindowsModel));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    setWslHostBridge(bridge);

    const proxy = new LlmCostProxy();
    await proxy.start();
    cleanup.push(() => proxy.stop());

    const route = proxy.createRoute(`http://127.0.0.1:${modelPort}/v1`, { level: 'medium' });
    const res = await fetch(`${route.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'qwen-local', messages: [{ role: 'user', content: '120+235' }], stream: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('"content":"355"');
    expect(seenHost).toBe(`127.0.0.1:${modelPort}`);
    expect(route.metrics().inputTokens).toBe(12);
    expect(route.metrics().outputTokens).toBe(4);
    expect(bridge.stats().streamsOpened).toBeGreaterThanOrEqual(1);
  });

  it('allocates ephemeral forwarders via forwardLoopbackUrl(), preserves URL shapes, and blocks Windows from dialing back into them', async () => {
    const mockWindowsModel = createHttpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: req.url, ok: true }));
    });
    const modelPort = await listen(mockWindowsModel);
    cleanup.push(() => closeServer(mockWindowsModel));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });

    // Bare origin preserves absence of trailing slash (critical for Ollama `${baseUrl}/api/tags`).
    const bareOrigin = `http://127.0.0.1:${modelPort}`;
    const forwardedBare = await bridge.forwardLoopbackUrl(bareOrigin);
    expect(forwardedBare).not.toBe(bareOrigin);
    expect(forwardedBare.endsWith('/')).toBe(false);

    // Path + query preserved; same target port reuses the cached forwarder port.
    const withPath = `http://localhost:${modelPort}/v1/models?x=1`;
    const forwardedPath = await bridge.forwardLoopbackUrl(withPath);
    const uBare = new URL(forwardedBare);
    const uPath = new URL(forwardedPath);
    expect(uPath.port).toBe(uBare.port);
    expect(uPath.pathname).toBe('/v1/models');
    expect(uPath.search).toBe('?x=1');

    // Real HTTP fetch through the ephemeral forwarder reaches the mock Windows server!
    const res = await fetch(`${forwardedBare}/api/version`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: '/api/version', ok: true });

    // Non-loopback and Relay ports are never rewritten.
    expect(await bridge.forwardLoopbackUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1');
    expect(await bridge.forwardLoopbackUrl('http://127.0.0.1:8787/api/health')).toBe('http://127.0.0.1:8787/api/health');

    // Loop prevention: the forwarder port was registered via FORBID_PORT, so openStream refuses it.
    const fwdPort = Number(uBare.port);
    expect(bridge.isForwarderPort(fwdPort)).toBe(true);
    await expect(bridge.openStream(fwdPort)).rejects.toMatchObject({ code: 'EFORBIDDEN' });
  });

  it('prevents Windows client from dialing serverPort, tunnelPort, or Windows system ports', async () => {
    const serverSrv = createNetServer((s) => s.end('should-not-reach'));
    const fakeServerPort = await listen(serverSrv);
    cleanup.push(() => closeServer(serverSrv));

    // Allow fakeServerPort on the WSL side relayPorts override so the request reaches the Windows client,
    // verifying Windows' own defense-in-depth `forbiddenPorts` gate refuses it with EFORBIDDEN.
    const { bridge, info } = await startBridgePair({
      serverPort: fakeServerPort,
      relayPorts: () => [],
    });

    await expect(bridge.openStream(fakeServerPort)).rejects.toMatchObject({ code: 'EFORBIDDEN' });
    await expect(bridge.openStream(info.port)).rejects.toMatchObject({ code: 'EFORBIDDEN' });
    await expect(bridge.openStream(445)).rejects.toMatchObject({ code: 'EFORBIDDEN' });
  });

  it('bridges HTTPS requests with TLS preserved end-to-end', async () => {
    const { cert, key } = selfSignedLocalCert();
    const httpsSrv = createHttpsServer({ cert, key }, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ secure: true }));
    });
    const httpsPort = await listen(httpsSrv);
    cleanup.push(() => closeServer(httpsSrv));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const stream = await bridge.connectLoopback('127.0.0.1', httpsPort);
    const { connect: tlsConnect } = await import('node:tls');
    const body = await new Promise<string>((resolve, reject) => {
      const tlsSock = tlsConnect({ socket: stream, ca: cert, servername: 'localhost' });
      let out = '';
      tlsSock.once('secureConnect', () => {
        tlsSock.write(`GET / HTTP/1.1\r\nHost: localhost:${httpsPort}\r\nConnection: close\r\n\r\n`);
      });
      tlsSock.on('data', (d) => (out += d.toString('utf8')));
      tlsSock.on('end', () => resolve(out));
      tlsSock.on('error', reject);
    });
    expect(body).toContain('HTTP/1.1 200 OK');
    expect(body).toContain('{"secure":true}');
  });

  it('streams >1.5 MiB bidirectionally with window flow control and exact byte integrity', async () => {
    const payload = randomBytes(1536 * 1024); // 1.5 MiB (6x initial 256 KiB window)
    const expectedHash = createHash('sha256').update(payload).digest('hex');

    const echoSrv = createHttpServer((req: IncomingMessage, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      req.pipe(res);
    });
    const echoPort = await listen(echoSrv);
    cleanup.push(() => closeServer(echoSrv));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const forwarded = await bridge.forwardLoopbackUrl(`http://127.0.0.1:${echoPort}`);

    const res = await fetch(`${forwarded}/echo`, {
      method: 'POST',
      body: new Uint8Array(payload),
    });
    expect(res.status).toBe(200);
    const got = Buffer.from(await res.arrayBuffer());
    expect(got.length).toBe(payload.length);
    expect(createHash('sha256').update(got).digest('hex')).toBe(expectedHash);
  });

  it('multiplexes 20 concurrent HTTP requests cleanly over one bridge tunnel', async () => {
    const srv = createHttpServer((req, res) => {
      const id = req.url?.slice(1) ?? '';
      // Slight staggered delay so responses interleave across streams.
      setTimeout(
        () => {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`reply-${id}`);
        },
        (Number(id) % 5) * 5,
      );
    });
    const port = await listen(srv);
    cleanup.push(() => closeServer(srv));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const forwarded = await bridge.forwardLoopbackUrl(`http://127.0.0.1:${port}`);

    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(`${forwarded}/${i}`).then((r) => r.text())));
    expect(results).toEqual(Array.from({ length: 20 }, (_, i) => `reply-${i}`));
  });

  it('reconnects automatically if the tunnel drops and continues serving requests', async () => {
    const srv = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('alive');
    });
    const port = await listen(srv);
    cleanup.push(() => closeServer(srv));

    const bridge = new WslHostBridge({ keepaliveMs: 0, localDial: alwaysRefusedLocalDial() });
    const info = await bridge.start();
    let connects = 0;
    const client = new WslBridgeClient({
      tunnelPort: info.port,
      token: info.token,
      serverPort: 8787,
      reconnectBaseMs: 25,
      reconnectMaxMs: 100,
      onConnected: () => {
        connects++;
      },
    });
    client.start();
    expect(await bridge.waitUntilConnected(3000)).toBe(true);
    cleanup.push(async () => {
      client.stop();
      await bridge.stop();
    });

    const forwarded = await bridge.forwardLoopbackUrl(`http://127.0.0.1:${port}`);
    expect(await (await fetch(forwarded)).text()).toBe('alive');
    expect(connects).toBe(1);

    // Force-replace tunnel with a valid then immediately closed connection to simulate drop.
    await new Promise<void>((resolve) => {
      const drop = createConnection({ host: '127.0.0.1', port: info.port }, () => {
        drop.write(`${info.token}\n`);
        setTimeout(() => {
          drop.destroy();
          resolve();
        }, 20);
      });
    });

    // Wait for WslBridgeClient automatic reconnect (2nd connect) AND server-side auth completion.
    let reconnected = false;
    for (let i = 0; i < 60; i++) {
      if (connects >= 2 && bridge.connected()) {
        reconnected = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(reconnected).toBe(true);
    expect(await (await fetch(forwarded)).text()).toBe('alive');
  });

  it('bridges loopback endpoints and HTTP MCP servers for agent runners via newEnoughOnly()', async () => {
    const mockModel = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: 'model' }));
    });
    const mockMcp = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: 'mcp' }));
    });
    const modelPort = await listen(mockModel);
    const mcpPort = await listen(mockMcp);
    cleanup.push(() => closeServer(mockModel));
    cleanup.push(() => closeServer(mockMcp));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    setWslHostBridge(bridge);

    let capturedOpts: RunOptions | undefined;
    const inner: AgentRunner = {
      provider: 'claude',
      async run(o: RunOptions): Promise<RunResult> {
        capturedOpts = o;
        return { sessionId: 'sess-1' };
      },
    };
    const wrapped = newEnoughOnly('claude', () => inner);
    const result = await wrapped.run({
      bin: process.execPath,
      cwd: process.cwd(),
      prompt: 'hi',
      systemPrompt: '',
      permission: 'full',
      env: process.env,
      signal: new AbortController().signal,
      backends: {
        apis: {},
        endpoints: [
          { id: 'qwen', name: 'Local Qwen', baseUrl: `http://127.0.0.1:${modelPort}/v1`, models: ['qwen'] },
          { id: 'remote', name: 'Remote', baseUrl: 'https://example.com/v1', models: ['m'] },
        ],
      },
      mcpServers: [
        { name: 'win-mcp', transport: 'http', command: '', args: [], url: `http://127.0.0.1:${mcpPort}/mcp`, env: {}, headers: {} },
        { name: 'stdio-mcp', transport: 'stdio', command: 'echo', args: [], url: '', env: {}, headers: {} },
      ],
      onEvent: () => {},
    });
    expect(result.sessionId).toBe('sess-1');
    expect(capturedOpts).toBeDefined();
    const qwenUrl = capturedOpts!.backends!.endpoints[0]!.baseUrl;
    expect(qwenUrl).not.toBe(`http://127.0.0.1:${modelPort}/v1`);
    expect(capturedOpts!.backends!.endpoints[1]!.baseUrl).toBe('https://example.com/v1');
    const mcpUrl = (capturedOpts!.mcpServers![0] as { transport: 'http'; url: string }).url;
    expect(mcpUrl).not.toBe(`http://127.0.0.1:${mcpPort}/mcp`);

    expect(await (await fetch(qwenUrl)).json()).toEqual({ ok: 'model' });
    expect(await (await fetch(mcpUrl)).json()).toEqual({ ok: 'mcp' });
  });

  it('bridges OllamaManager system runtime probe and LocalMemoryEmbeddings over WslHostBridge', async () => {
    const mockOllama = createHttpServer((req, res) => {
      if (req.url === '/api/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.12.3' }));
        return;
      }
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen3:8b', size: 4_000_000_000 }] }));
        return;
      }
      if (req.url === '/api/ps') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      if (req.url === '/api/embeddings') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ embedding: [0.1, 0.2, 0.3] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const ollamaPort = await listen(mockOllama);
    cleanup.push(() => closeServer(mockOllama));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    setWslHostBridge(bridge);

    // 1. LocalMemoryEmbeddings reaches Windows Ollama through WslHostBridge.
    const embeddings = new LocalMemoryEmbeddings({} as never);
    const vec = await embeddings.embed(
      { enabled: true, provider: 'ollama', baseUrl: `http://127.0.0.1:${ollamaPort}`, model: 'nomic-embed-text' },
      'hello',
    );
    expect(vec).toEqual([0.1, 0.2, 0.3]);

    // 2. OllamaManager discovers Windows Ollama via OLLAMA_HOST while preserving canonical URL.
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'relay-wsl-ollama-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const mgr = new OllamaManager(dir, {
      env: { ...process.env, OLLAMA_HOST: `http://127.0.0.1:${ollamaPort}` },
      findSystemBinary: () => undefined,
      probeHostMemory: async () => ({
        totalRamBytes: 32 * 1024 ** 3,
        availableRamBytes: 24 * 1024 ** 3,
        unifiedMemory: false,
      }),
    });
    const fakeSettings = {
      backends: { view: () => ({ apis: [], endpoints: [], deletedEndpoints: [] }) },
    } as never;
    const status = await mgr.status(fakeSettings);
    expect(status.runtime.source).toBe('system');
    expect(status.runtime.running).toBe(true);
    expect(status.runtime.version).toBe('0.12.3');
    // Canonical URL is preserved (not the ephemeral forwarder port).
    expect(status.runtime.url).toBe(`http://127.0.0.1:${ollamaPort}`);
    expect(status.localModels.map((m) => m.name)).toEqual(['qwen3:8b']);
    // HTTP keep-alive may pool multiple Ollama calls onto one bridged TCP stream, so expect >= 2.
    expect(bridge.stats().streamsOpened).toBeGreaterThanOrEqual(2);
  });

  it('uses defaultPort 443 and Host: localhost for HTTPS requests without an explicit port (HIGH-1 regression)', async () => {
    const dialed: Array<{ host: string; port: number }> = [];
    const bridge = new WslHostBridge({
      keepaliveMs: 0,
      localDial: (host, port) => {
        dialed.push({ host, port });
        const fake = new Socket();
        queueMicrotask(() => {
          fake.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
        });
        return fake;
      },
    });
    await bridge.start();
    cleanup.push(() => bridge.stop());

    // Invoke https.request with wslBridgeRequestOptions on an omitted-port HTTPS URL.
    await new Promise<void>((resolve) => {
      const req = httpsRequest(new URL('https://localhost/v1/models'), {
        method: 'GET',
        ...wslBridgeRequestOptions('https:', bridge),
      });
      // Host header should be `localhost` (not `localhost:80`).
      expect(req.getHeader('host')).toBe('localhost');
      req.on('error', () => resolve());
      req.end();
    });
    expect(dialed.length).toBeGreaterThanOrEqual(1);
    expect(dialed.every((d) => d.port === 443)).toBe(true);
  });

  it('bridges real HTTPS requests through wslBridgeRequestOptions() with TLS intact', async () => {
    const { cert, key } = selfSignedLocalCert();
    const httpsSrv = createHttpsServer({ cert, key }, (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ host: req.headers.host, ok: true }));
    });
    const httpsPort = await listen(httpsSrv);
    cleanup.push(() => closeServer(httpsSrv));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const body = await new Promise<string>((resolve, reject) => {
      const req = httpsRequest(
        new URL(`https://localhost:${httpsPort}/v1/models`),
        {
          method: 'GET',
          ca: cert,
          ...wslBridgeRequestOptions('https:', bridge),
        },
        (res) => {
          let out = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (out += c));
          res.on('end', () => resolve(out));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(JSON.parse(body)).toEqual({ host: `localhost:${httpsPort}`, ok: true });
    expect(bridge.stats().streamsOpened).toBe(1);
  });

  it('sends RST and cleans up Windows sockets when stream.destroy() follows stream.end() before remote EOF (HIGH-2 regression)', async () => {
    let serverSocketClosed = false;
    const bigSrv = createNetServer((sock) => {
      sock.resume();
      sock.on('error', () => {});
      sock.once('close', () => {
        serverSocketClosed = true;
      });
      // Write >512 KiB (2x initial 256 KiB window) so Windows pauses for flow-control credit.
      sock.write(Buffer.alloc(512 * 1024, 0x41));
    });
    const bigPort = await listen(bigSrv);
    cleanup.push(() => closeServer(bigSrv));

    const { bridge, client } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const stream = await bridge.openStream(bigPort);
    expect(client.activeStreamCount()).toBe(1);

    // Send FIN then destroy cleanly while Windows is still streaming.
    stream.end('GET / HTTP/1.1\r\n\r\n');
    await new Promise((r) => setTimeout(r, 30));
    stream.destroy();

    // Windows client MUST receive RST and release both its stream slot and target socket.
    for (let i = 0; i < 40 && (client.activeStreamCount() > 0 || !serverSocketClosed); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(client.activeStreamCount()).toBe(0);
    expect(serverSocketClosed).toBe(true);
  });

  it('preserves TCP half-close (SHUT_WR) across ensureForwarder() (HIGH-3 regression)', async () => {
    const halfOpenSrv = createNetServer({ allowHalfOpen: true }, (sock) => {
      let received = '';
      sock.setEncoding('utf8');
      sock.on('data', (c) => (received += c));
      sock.on('end', () => {
        setTimeout(() => {
          sock.end(`REPLY:${received}`);
        }, 30);
      });
    });
    const halfOpenPort = await listen(halfOpenSrv);
    cleanup.push(() => closeServer(halfOpenSrv));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const forwarded = await bridge.forwardLoopbackUrl(`http://127.0.0.1:${halfOpenPort}`);
    const fwdPort = Number(new URL(forwarded).port);

    const reply = await new Promise<string>((resolve, reject) => {
      const sock = createConnection({ host: '127.0.0.1', port: fwdPort });
      let out = '';
      sock.setEncoding('utf8');
      sock.once('connect', () => sock.end('HELLO'));
      sock.on('data', (c) => (out += c));
      sock.on('end', () => resolve(out));
      sock.on('error', reject);
    });
    expect(reply).toBe('REPLY:HELLO');
  });

  it('tries dual-stack local WSL2 (127.0.0.1 then ::1) for localhost before falling back to Windows (MEDIUM-1)', async () => {
    const attempted: string[] = [];
    const { bridge } = await startBridgePair({
      localDial: (host, port) => {
        attempted.push(`${host}:${port}`);
        const fake = new Socket();
        queueMicrotask(() => {
          fake.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
        });
        return fake;
      },
    });
    await expect(bridge.connectLoopback('localhost', 59999)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(attempted).toEqual(['127.0.0.1:59999', '::1:59999']);
  });

  it('detects dead half-open tunnels via missing keepalive PONG (LOW-1)', async () => {
    const bridge = new WslHostBridge({ keepaliveMs: 40 });
    const info = await bridge.start();
    cleanup.push(() => bridge.stop());

    // Silent peer that authenticates but never replies to PING.
    const silent = createConnection({ host: '127.0.0.1', port: info.port }, () => {
      silent.write(`${info.token}\n`);
    });
    cleanup.push(() => {
      silent.destroy();
    });
    expect(await bridge.waitUntilConnected(2000)).toBe(true);

    // Wait for 2 keepalive intervals: missed PONG must drop the dead tunnel.
    for (let i = 0; i < 30 && bridge.connected(); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(bridge.connected()).toBe(false);
  });

  it('fires WslBridgeStream idle timeout via setTimeout()', async () => {
    const silentSrv = createNetServer(() => {});
    const silentPort = await listen(silentSrv);
    cleanup.push(() => closeServer(silentSrv));

    const { bridge } = await startBridgePair({ localDial: alwaysRefusedLocalDial() });
    const stream = await bridge.openStream(silentPort);
    const timedOut = await new Promise<boolean>((resolve) => {
      stream.setTimeout(30, () => resolve(true));
      setTimeout(() => resolve(false), 500);
    });
    stream.destroy();
    expect(timedOut).toBe(true);
  });
});
