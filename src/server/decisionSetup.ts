import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DECISION_MODEL_PRESETS, DEFAULT_DECISION_CONFIDENCE, type DecisionPresetId, type DecisionSetupStatus } from '../shared/types';
import { DATA_DIR, type SettingsStore } from './settings';

const execFileAsync = promisify(execFile);

/*
 * One-click local setup & process manager for open-source System 1 decision models (Laya / THX-01)
 * behind a local `POST /v1/systemone` FastAPI server inside `<dataDir>/decision-model/`.
 *
 * Installs `laya[serve]` into a dedicated Python virtual environment (never touching the system
 * Python), downloads the selected Hugging Face checkpoint on first run, starts a local uvicorn
 * server bound strictly to `127.0.0.1:<ephemeralPort>`, and saves the connection in Settings once
 * `/health` reports ready.
 */

const SERVE_PY = `import os
import sys
from fastapi import FastAPI
from pydantic import BaseModel
import uvicorn
import laya

MODEL = os.environ.get("LAYA_MODEL", "convaiinnovations/laya-multilingual")
agent = laya.Agent(MODEL)
app = FastAPI()

class SystemOneRequest(BaseModel):
    state: str
    questions: dict
    model: str | None = None

@app.get("/health")
def health():
    return {"ok": True, "model": MODEL}

@app.post("/v1/systemone")
def systemone(req: SystemOneRequest):
    out = agent.predict(req.state, req.questions)
    return out if isinstance(out, dict) and "answers" in out else {"answers": out}

if __name__ == "__main__":
    port = int(os.environ.get("LAYA_PORT", "8178"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
`;

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function venvPython(venvDir: string): string {
  return process.platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python');
}

async function waitForHealth(url: string, proc: ChildProcess, timeoutMs = 180_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Decision model server exited early (code ${proc.exitCode})`);
    }
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
    } catch {
      /* still starting / downloading weights */
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error('Timed out waiting for the local decision model server to start');
}

export class DecisionModelManager {
  private state: DecisionSetupStatus = { status: 'idle' };
  private proc: ChildProcess | undefined;
  private runId = 0;

  constructor(private dataDir = DATA_DIR) {}

  status(): DecisionSetupStatus {
    return { ...this.state };
  }

  stop(): void {
    this.runId++;
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    this.proc = undefined;
    this.state = { status: 'idle' };
  }

  /**
   * Starts installing (if needed) and launching the chosen open-source decision model preset in the
   * background, saving its local `127.0.0.1` URL into `settings` once ready.
   */
  startSetup(presetId: DecisionPresetId, settings: SettingsStore): DecisionSetupStatus {
    const preset = DECISION_MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`Unknown decision model preset: ${presetId}`);
    }
    this.stop();
    const myRun = this.runId;
    this.state = {
      status: 'installing',
      presetId,
      model: preset.repo,
      message: `Preparing Python environment for ${preset.name}…`,
    };

    void this.runSetup(myRun, preset, settings).catch((err: unknown) => {
      if (this.runId !== myRun) return;
      this.state = {
        status: 'error',
        presetId,
        model: preset.repo,
        error: (err as Error).message.slice(0, 400),
      };
    });

    return this.status();
  }

  private async runSetup(myRun: number, preset: (typeof DECISION_MODEL_PRESETS)[number], settings: SettingsStore): Promise<void> {
    const root = join(this.dataDir, 'decision-model');
    const venvDir = join(root, 'venv');
    const py = venvPython(venvDir);
    mkdirSync(root, { recursive: true });

    const sysPython = process.platform === 'win32' ? 'python' : 'python3';
    if (!existsSync(py)) {
      await execFileAsync(sysPython, ['-m', 'venv', venvDir], { timeout: 60_000 }).catch(() => {
        throw new Error(`Python 3 (${sysPython}) is required for one-click local setup.`);
      });
    }
    if (this.runId !== myRun) return;

    // Install laya[serve] only if not already importable in the isolated venv.
    const hasLaya = await execFileAsync(py, ['-c', 'import laya, fastapi, uvicorn'], { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (!hasLaya) {
      this.state = {
        status: 'installing',
        presetId: preset.id,
        model: preset.repo,
        message: 'Installing laya[serve] into isolated environment…',
      };
      await execFileAsync(py, ['-m', 'pip', 'install', '--quiet', 'laya[serve]', 'fastapi', 'uvicorn'], {
        timeout: 300_000,
      });
    }
    if (this.runId !== myRun) return;

    const scriptPath = join(root, 'serve.py');
    writeFileSync(scriptPath, SERVE_PY, 'utf8');
    const port = await findFreePort();
    const url = `http://127.0.0.1:${port}`;

    this.state = {
      status: 'starting',
      presetId: preset.id,
      url,
      model: preset.repo,
      message: `Downloading / loading ${preset.repo} on ${url}…`,
    };

    const stderrChunks: string[] = [];
    const child = spawn(py, [scriptPath], {
      cwd: root,
      env: { ...process.env, LAYA_MODEL: preset.repo, LAYA_PORT: String(port) },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(d.toString('utf8'));
    });
    this.proc = child;
    child.on('exit', () => {
      if (this.proc === child) this.proc = undefined;
    });

    try {
      await waitForHealth(url, child);
    } catch (err) {
      if (child.exitCode === null) child.kill('SIGTERM');
      const tail = stderrChunks.join('').trim().slice(-240);
      throw new Error(tail ? `${(err as Error).message}: ${tail}` : (err as Error).message);
    }
    if (this.runId !== myRun) {
      if (child.exitCode === null) child.kill('SIGTERM');
      return;
    }

    const prev = settings.labs().decision;
    settings.setDecision({
      backend: 'systemone',
      presetId: preset.id,
      url,
      systemoneModel: preset.repo,
      minConfidence: prev?.minConfidence ?? DEFAULT_DECISION_CONFIDENCE,
      ...(prev?.gates ? { gates: prev.gates } : {}),
    });

    this.state = {
      status: 'ready',
      presetId: preset.id,
      url,
      model: preset.repo,
      message: `Connected to ${preset.name} on ${url}`,
    };
  }
}
