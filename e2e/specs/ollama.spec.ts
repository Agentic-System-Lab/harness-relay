import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { expect, test } from '../fixtures';
import { installFakeClis, notInstalledBut } from '../support/fake-cli';
import { startRelay, type RelayServer } from '../support/relay';

const GIB = 1024 ** 3;

interface FakeOllama {
  url: string;
  holdWarmup: () => void;
  releaseWarmup: () => void;
  close: () => Promise<void>;
}

async function startFakeOllama(): Promise<FakeOllama> {
  const tags = [
    { name: 'tiny-coder:1b', size: 400 * 1024 * 1024, details: { parameter_size: '1B', quantization_level: 'Q4_K_M' } },
    { name: 'tiny-chat:1b', size: 450 * 1024 * 1024, details: { parameter_size: '1B', quantization_level: 'Q4_K_M' } },
    { name: 'mega-giant:999b', size: 900 * GIB, details: { parameter_size: '999B', quantization_level: 'Q4_K_M' } },
  ];
  let warmupGate: Promise<void> | undefined;
  let releaseGate: (() => void) | undefined;

  const readJson = (req: IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(raw || '{}') as Record<string, unknown>);
        } catch {
          resolve({});
        }
      });
    });

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/';
    res.setHeader('Content-Type', 'application/json');
    if (url === '/api/version') {
      res.end(JSON.stringify({ version: '0.40.24' }));
      return;
    }
    if (url === '/api/ps') {
      res.end(JSON.stringify({ models: [] }));
      return;
    }
    if (url === '/api/tags') {
      res.end(JSON.stringify({ models: tags }));
      return;
    }
    if (url === '/api/show' && req.method === 'POST') {
      res.end(JSON.stringify({ parameters: 'num_ctx 32768' }));
      return;
    }
    if (url === '/api/pull' && req.method === 'POST') {
      const body = await readJson(req);
      const model = typeof body.model === 'string' ? body.model : 'pulled:1b';
      if (!tags.some((t) => t.name === model)) {
        tags.push({ name: model, size: 500 * 1024 * 1024, details: { parameter_size: '1B', quantization_level: 'Q4_K_M' } });
      }
      res.end(
        [
          JSON.stringify({ status: 'downloading', digest: 'sha256:e2e', total: 500 * 1024 * 1024, completed: 500 * 1024 * 1024 }),
          JSON.stringify({ status: 'success' }),
        ].join('\n') + '\n',
      );
      return;
    }
    if (url === '/api/generate' && req.method === 'POST') {
      if (warmupGate) await warmupGate;
      res.end(JSON.stringify({ done: true, response: 'ok' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    holdWarmup: () => {
      warmupGate = new Promise<void>((r) => {
        releaseGate = r;
      });
    },
    releaseWarmup: () => {
      const fn = releaseGate;
      warmupGate = undefined;
      releaseGate = undefined;
      fn?.();
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test.describe('Local Ollama one-click install and quick-connect', () => {
  test('shows one-click Install Ollama option when Ollama is not running on the host', async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings/backends');
    const ollama = page.locator('#settings-backends-ollama');
    await expect(ollama.locator('summary')).toContainText('Ollama (local)');
    await ollama.locator('summary').click();
    await expect(ollama.locator('.ollama-status-bar')).toBeVisible();
    await expect(ollama.locator('.ollama-status-bar')).toContainText(/available for models/);
  });

  test('enforces memory check, single-flight preparation lock, warm-up, multi-model connect and responsive layouts', async ({
    browser,
  }) => {
    const fakeOllama = await startFakeOllama();
    const fakeBinDir = await installFakeClis();
    let relay: RelayServer | undefined;
    try {
      relay = await startRelay({
        fakeBinDir,
        missingClis: notInstalledBut(),
        env: { OLLAMA_HOST: fakeOllama.url },
      });

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await page.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:sandbox-setup-asked', '1');
        localStorage.setItem('relay:withheld-env-seen', '1');
        if (localStorage.getItem('relay:lang') === null) localStorage.setItem('relay:lang', 'en');
      });
      const code = await relay.newSignInCode();
      await page.goto(`${relay.base}/#code=${code}`);
      await page.waitForURL((u) => !u.hash.includes('code='));
      await page.goto(relay.base + '/#/settings/backends');

      const ollama = page.locator('#settings-backends-ollama');
      await ollama.locator('summary').click();
      await expect(ollama).toContainText('System Ollama v0.40.24 · Running');

      // 1. Memory check: 900 GB local model is marked insufficient and Connect is disabled
      const hugeRow = ollama.locator('.ollama-model-row', { hasText: 'mega-giant:999b' });
      await expect(hugeRow).toContainText('Not enough memory');
      await expect(hugeRow.getByRole('button', { name: 'Connect' })).toBeDisabled();

      // Custom model input also warns and disables Connect for oversized tags
      const customInput = ollama.getByLabel('Connect another Ollama model');
      await customInput.fill('giant-llm:500b');
      await expect(ollama.locator('.warn-line')).toContainText('Estimated');
      await expect(
        ollama.locator('.ollama-group', { hasText: 'Connect another Ollama model' }).getByRole('button', { name: 'Connect' }),
      ).toBeDisabled();
      await customInput.fill('');

      // 2. Single-flight preparation lock + warm-up: hold warm-up on tiny-coder:1b
      fakeOllama.holdWarmup();
      const firstRow = ollama.locator('.ollama-model-row', { hasText: 'tiny-coder:1b' });
      const secondRow = ollama.locator('.ollama-model-row', { hasText: 'tiny-chat:1b' });
      await firstRow.getByRole('button', { name: 'Connect' }).click();

      // Progress panel visible, single-flight hint shown, other Connect button disabled
      await expect(ollama.locator('.ollama-progress')).toBeVisible();
      await expect(ollama.locator('.ollama-progress')).toContainText('Only one model can be prepared at a time');
      await expect(secondRow.getByRole('button', { name: 'Connect' })).toBeDisabled();

      // Server-side 409 Conflict for concurrent preparation attempt
      let conflictErr = '';
      try {
        await relay.api('/api/backends/ollama/models', { method: 'POST', body: { model: 'tiny-chat:1b' } });
      } catch (e) {
        conflictErr = (e as Error).message;
      }
      expect(conflictErr).toContain('409');

      // Release warm-up -> tiny-coder:1b becomes connected with warm-up latency
      fakeOllama.releaseWarmup();
      const connectedGroup = ollama.locator('.ollama-group', { hasText: 'Connected Ollama models' });
      await expect(connectedGroup).toContainText('ollama/tiny-coder:1b');
      await expect(connectedGroup).toContainText(/Warmed up in \d+ ms/);

      // 3. Connect a second model -> BOTH stay connected simultaneously
      await secondRow.getByRole('button', { name: 'Connect' }).click();
      await expect(connectedGroup).toContainText('Connected Ollama models (2)');
      await expect(connectedGroup).toContainText('ollama/tiny-coder:1b');
      await expect(connectedGroup).toContainText('ollama/tiny-chat:1b');

      // 4. Responsive check across 1280, 820 (tablet), 390 (phone), 320 (narrow phone) in en & zh-TW
      for (const width of [1280, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `horizontal overflow at ${width}px (en)`).toBeLessThanOrEqual(1);
      }
      await page.evaluate(() => {
        localStorage.setItem('relay:lang', 'zh-TW');
        location.reload();
      });
      await page.locator('#settings-backends-ollama summary').click();
      await expect(page.locator('#settings-backends-ollama')).toContainText('已連線的 Ollama 模型（2）');
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `horizontal overflow at ${width}px (zh-TW)`).toBeLessThanOrEqual(1);
      }

      // 5. Disconnect one model -> the other remains connected
      page.once('dialog', (d) => d.accept());
      const rowToRemove = page.locator('#settings-backends-ollama .ollama-model-row', { hasText: 'ollama/tiny-coder:1b' });
      await rowToRemove.getByRole('button', { name: '中斷連線' }).click();
      await expect(page.locator('#settings-backends-ollama')).toContainText('已連線的 Ollama 模型（1）');
      await expect(page.locator('#settings-backends-ollama')).toContainText('ollama/tiny-chat:1b');

      await context.close();
    } finally {
      await relay?.stop();
      await fakeOllama.close();
    }
  });
});
