import { spawn } from 'node:child_process';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { decodePreviewResponse, encodePreviewRequest, FORWARD_HTTP, TCP_PIPE, WAIT_PORT } from '../src/server/previewDockerWire';
import { slow } from './timeouts';

// The port check runs in the forwarder as `node --input-type=module -e WAIT_PORT <port> <seconds>`,
// with its stdin held open by Relay while it waits. Here it runs on this computer's Node.

const servers: (Server | HttpServer)[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function listen(port = 0): Promise<number> {
  const server = createServer((socket) => socket.end());
  servers.push(server);
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
}

/** A port nothing listens on: one that was free a moment ago. */
async function freePort(): Promise<number> {
  const port = await listen();
  await new Promise((resolve) => servers.pop()!.close(resolve));
  return port;
}

function waitPort(port: number, seconds: number, closeStdin = false): Promise<{ code: number | null; ms: number }> {
  const started = Date.now();
  const child = spawn(process.execPath, ['--input-type=module', '-e', WAIT_PORT, String(port), String(seconds)], {
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  if (closeStdin) child.stdin.end();
  return new Promise((resolve) =>
    child.on('exit', (code) => {
      child.stdin.destroy();
      resolve({ code, ms: Date.now() - started });
    }),
  );
}

it('ends with 0 as soon as the port answers, though Relay still holds its stdin open', async () => {
  const port = await listen();
  const { code, ms } = await waitPort(port, 30);
  expect(code).toBe(0);
  expect(ms).toBeLessThan(slow(5000));
});

it('keeps trying until the app starts listening', async () => {
  const port = await freePort();
  const waiting = waitPort(port, 30);
  await new Promise((resolve) => setTimeout(resolve, 700));
  await listen(port);
  expect((await waiting).code).toBe(0);
});

it('ends with 3 when the port stays closed past its time, for Relay to ask again', async () => {
  const { code } = await waitPort(await freePort(), 1);
  expect(code).toBe(3);
});

it('ends with 4 when Relay stops waiting and closes its stdin', async () => {
  const { code, ms } = await waitPort(await freePort(), 30, true);
  expect(code).toBe(4);
  expect(ms).toBeLessThan(slow(5000));
});

it('pipes a raw connection to the app’s port through its stdin and stdout, and ends with its stdin', async () => {
  // An echo server stands in for the app's WebSocket.
  const server = createServer((socket) => socket.pipe(socket));
  servers.push(server);
  const port = await new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
  const child = spawn(process.execPath, ['--input-type=module', '-e', TCP_PIPE, String(port)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const echoed = new Promise<string>((resolve) => {
    let text = '';
    child.stdout.on('data', (chunk: Buffer) => {
      text += chunk.toString('latin1');
      if (text.length >= 6) resolve(text);
    });
  });
  child.stdin.write(Buffer.from([0x81, 0x04, 0x70, 0x69, 0x6e, 0x67]));
  expect(Buffer.from(await echoed, 'latin1')).toEqual(Buffer.from([0x81, 0x04, 0x70, 0x69, 0x6e, 0x67]));
  const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
  child.stdin.end();
  expect(await exited).toBe(0);
});

it('ends with 1 when nothing listens on the app’s port', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ['--input-type=module', '-e', TCP_PIPE, String(port)], { stdio: ['pipe', 'ignore', 'ignore'] });
  expect(await new Promise<number | null>((resolve) => child.on('exit', resolve))).toBe(1);
});

it('forwards HTTP with Host: localhost:<port> and normalizes same-origin redirects while keeping external ones untouched', async () => {
  let seenHost = '';
  const server = createHttpServer((req, res) => {
    seenHost = req.headers.host ?? '';
    if (req.url === '/local-redirect') {
      res.writeHead(302, { Location: `http://${seenHost}/after?ok=1` });
      res.end();
      return;
    }
    if (req.url === '/proto-rel-redirect') {
      res.writeHead(302, { Location: `//${seenHost}/rel#top` });
      res.end();
      return;
    }
    if (req.url === '/ip-redirect') {
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/ip` });
      res.end();
      return;
    }
    if (req.url === '/v6-redirect') {
      res.writeHead(302, { Location: `http://[::1]:${port}/v6` });
      res.end();
      return;
    }
    if (req.url === '/other-port-redirect') {
      res.writeHead(302, { Location: `http://localhost:${port + 1}/other` });
      res.end();
      return;
    }
    if (req.url === '/external-redirect') {
      res.writeHead(302, { Location: 'https://outside.example/phish' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('host=' + seenHost);
  });
  servers.push(server);
  const port = await new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );

  const forward = async (path: string) => {
    const stdin = await encodePreviewRequest(new Request(`http://preview.invalid${path}`));
    const child = spawn(process.execPath, ['--input-type=module', '-e', FORWARD_HTTP, String(port)], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.stdin.end(stdin);
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
    expect(code).toBe(0);
    return decodePreviewResponse(Buffer.concat(chunks), 'GET');
  };

  const ok = await forward('/');
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe(`host=localhost:${port}`);

  const localRedirect = await forward('/local-redirect');
  expect(localRedirect.status).toBe(302);
  expect(localRedirect.headers.get('location')).toBe('http://preview.invalid/after?ok=1');

  expect((await forward('/proto-rel-redirect')).headers.get('location')).toBe('http://preview.invalid/rel#top');
  expect((await forward('/ip-redirect')).headers.get('location')).toBe('http://preview.invalid/ip');
  expect((await forward('/v6-redirect')).headers.get('location')).toBe('http://preview.invalid/v6');
  expect((await forward('/other-port-redirect')).headers.get('location')).toBe(`http://localhost:${port + 1}/other`);

  const externalRedirect = await forward('/external-redirect');
  expect(externalRedirect.status).toBe(302);
  expect(externalRedirect.headers.get('location')).toBe('https://outside.example/phish');
});

it('forwards Range request headers and Content-Range / Accept-Ranges / Last-Modified response headers for media seeking', async () => {
  const payload = Buffer.from('0123456789abcdef');
  const server = createHttpServer((req, res) => {
    const range = req.headers.range;
    if (range === 'bytes=4-9') {
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Content-Range': 'bytes 4-9/16',
        'Last-Modified': 'Mon, 28 Dec 2026 00:00:00 GMT',
      });
      res.end(payload.subarray(4, 10));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' });
    res.end(payload);
  });
  servers.push(server);
  const port = await new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );

  const stdin = await encodePreviewRequest(new Request('http://preview.invalid/media/clip.mp4', { headers: { Range: 'bytes=4-9' } }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', FORWARD_HTTP, String(port)], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const chunks: Buffer[] = [];
  child.stdout.on('data', (c: Buffer) => chunks.push(c));
  child.stdin.end(stdin);
  const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
  expect(code).toBe(0);

  const res = decodePreviewResponse(Buffer.concat(chunks), 'GET');
  expect(res.status).toBe(206);
  expect(res.headers.get('content-range')).toBe('bytes 4-9/16');
  expect(res.headers.get('accept-ranges')).toBe('bytes');
  expect(res.headers.get('last-modified')).toBe('Mon, 28 Dec 2026 00:00:00 GMT');
  expect(await res.text()).toBe('456789');
});
