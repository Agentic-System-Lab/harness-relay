import { BACKEND_LIMITS, OLLAMA_PRESET_MODELS, type OllamaMemoryFit, type OllamaOpKind } from './types';

/*
 * Pure local-Ollama helpers shared by server and client, and formally proved in `bend/ollama.bend`
 * (cross-checked in `test/bend-verify.test.ts`).
 *
 * Key invariants:
 * - Single-flight preparation lock: at most ONE model preparation (or install/uninstall op) can run
 *   at a time (`ollamaPrepareGate`).
 * - Memory sufficiency check: a model whose estimated or measured runtime memory exceeds the host's
 *   effective memory budget is refused pre-flight, mid-pull, and post-pull before warm-up.
 * - Warm-up confirmation: a model is only committed as connected after it is present locally,
 *   passes the post-pull memory check, succeeds warm-up inference, and was not cancelled.
 * - Multi-model support: connecting a model preserves all previously connected Ollama models (no
 *   duplicates, up to `BACKEND_LIMITS.maxModels`); disconnecting removes only that model.
 * - Managed-only uninstall: uninstall only deletes Harness Relay's own private Ollama folder inside
 *   `DATA_DIR`, never a system-installed Ollama binary, and never while an operation is in flight.
 */

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** Minimum OS memory headroom kept outside local model loading on non-unified systems. */
export const OLLAMA_OS_HEADROOM_MIN_BYTES = 1.5 * GIB;

/** Multiplier applied to on-disk quantized model bytes for runtime RAM/VRAM (weights + KV + compute buffers). */
export const OLLAMA_MEMORY_OVERHEAD_MULTIPLIER = 1.25;

/** Fixed runtime overhead (KV cache + runner buffers) added on top of scaled weights. */
export const OLLAMA_MEMORY_FIXED_OVERHEAD_BYTES = 512 * MIB;

/** Ratio of effective memory budget above which a model fits but is considered tight. */
export const OLLAMA_TIGHT_MEMORY_RATIO = 0.85;

/** Safe Ollama model tag: e.g. `qwen3:8b`, `hf.co/user/model:Q4_K_M`, `llama3.1:8b-instruct-q4_K_M`. */
const OLLAMA_MODEL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/;

export function validOllamaModelName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > BACKEND_LIMITS.maxModelId) return false;
  if (trimmed.includes('..') || trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.endsWith(':')) return false;
  return OLLAMA_MODEL_NAME_RE.test(trimmed);
}

/** Normalizes an Ollama model tag for equality checks (treating `foo` and `foo:latest` as equivalent). */
export function sameOllamaModel(a: string, b: string): boolean {
  const na = a.trim();
  const nb = b.trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const tagA = na.includes(':') ? na : `${na}:latest`;
  const tagB = nb.includes(':') ? nb : `${nb}:latest`;
  return tagA === tagB;
}

/** Estimates runtime memory (RAM/VRAM) required for a model given its on-disk weight size in bytes. */
export function estimateRuntimeMemoryBytes(diskSizeBytes: number): number {
  if (!Number.isFinite(diskSizeBytes) || diskSizeBytes <= 0) return 0;
  return Math.ceil(diskSizeBytes * OLLAMA_MEMORY_OVERHEAD_MULTIPLIER) + OLLAMA_MEMORY_FIXED_OVERHEAD_BYTES;
}

/**
 * Estimates required runtime memory in bytes for an Ollama model name before pulling:
 * 1. Exact/normalized match in `OLLAMA_PRESET_MODELS`,
 * 2. Parameter-size suffix heuristic (e.g. `:70b`, `:32b`, `:14b`, `:8b`, `:e4b`, `:1.5b`, `:500m`),
 * 3. `undefined` when no reliable size hint is present (in which case the pull stream's first weight
 *    layer size and the post-pull `/api/tags` size enforce the memory check before warm-up).
 */
export function estimateMemoryFromModelName(name: string): number | undefined {
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  const preset = OLLAMA_PRESET_MODELS.find((p) => sameOllamaModel(p.id, trimmed));
  if (preset) return preset.minMemoryBytes;

  const lower = trimmed.toLowerCase();
  // Match parameter count tokens such as `:70b`, `:8b`, `:e4b`, `:1.5b`, `-32b-`, `:500m`, `:26b`.
  const match = /(?:^|[:\-_./])e?(\d+(?:\.\d+)?)(b|m)(?:$|[:\-_./])/.exec(lower);
  if (!match) return undefined;
  const value = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const billions = unit === 'm' ? value / 1000 : value;
  // Detect quantization hint (Q8 ~ 1.1 GB/B, FP16/BF16 ~ 2.1 GB/B, Q4 default ~ 0.62 GB/B).
  let bytesPerBillion = 0.62 * GIB;
  if (/(?:^|[:\-_])(f16|fp16|bf16)(?:$|[:\-_])/.test(lower)) bytesPerBillion = 2.05 * GIB;
  else if (/(?:^|[:\-_])q8(?:_0)?(?:$|[:\-_])/.test(lower)) bytesPerBillion = 1.08 * GIB;
  else if (/(?:^|[:\-_])q6(?:_k)?(?:$|[:\-_])/.test(lower)) bytesPerBillion = 0.84 * GIB;
  const estimatedDisk = Math.ceil(billions * bytesPerBillion);
  return estimateRuntimeMemoryBytes(estimatedDisk);
}

export interface MemoryBudgetInput {
  totalRamBytes: number;
  availableRamBytes: number;
  unifiedMemory: boolean;
  gpuVramTotalBytes?: number;
  gpuVramFreeBytes?: number;
  /** Bytes currently held by evictable Ollama models (from `/api/ps`). */
  evictableOllamaBytes?: number;
}

/**
 * Computes the effective memory ceiling in bytes available for running a local Ollama model
 * without exhausting OS memory.
 *
 * - Apple Silicon unified memory: capped by macOS's ~75% Metal wired ceiling AND current reclaimable
 *   RAM plus evictable Ollama-loaded models.
 * - Discrete GPU (NVIDIA / AMD): free VRAM (or total VRAM if free unavailable) plus usable host RAM
 *   after reserving OS headroom (Ollama offloads layers across VRAM + RAM), capped by total VRAM +
 *   safe RAM ceiling.
 * - CPU-only: available RAM plus evictable Ollama models, minus OS headroom (at least 1.5 GiB or 15%
 *   of total RAM, capped at 25% of total RAM on tiny machines).
 */
export function computeEffectiveMemoryBudget(input: MemoryBudgetInput): number {
  const totalRam = Math.max(0, Math.floor(input.totalRamBytes));
  const availRam = Math.max(0, Math.min(totalRam, Math.floor(input.availableRamBytes)));
  const evictable = Math.max(0, Math.floor(input.evictableOllamaBytes ?? 0));
  if (totalRam <= 0) return 0;

  if (input.unifiedMemory) {
    const metalCeiling = Math.floor(totalRam * 0.75);
    const osHeadroom = Math.min(Math.floor(totalRam * 0.25), Math.max(OLLAMA_OS_HEADROOM_MIN_BYTES, Math.floor(totalRam * 0.15)));
    const safeAvail = Math.max(0, availRam + evictable - osHeadroom);
    return Math.max(0, Math.min(metalCeiling, safeAvail));
  }

  const osHeadroom = Math.min(Math.floor(totalRam * 0.25), Math.max(OLLAMA_OS_HEADROOM_MIN_BYTES, Math.floor(totalRam * 0.15)));
  const safeRamCeiling = Math.max(0, totalRam - osHeadroom);
  const safeRamAvail = Math.max(0, Math.min(safeRamCeiling, availRam + evictable - osHeadroom));

  if (input.gpuVramTotalBytes && input.gpuVramTotalBytes > 0) {
    const vramTotal = Math.floor(input.gpuVramTotalBytes);
    const vramFree =
      input.gpuVramFreeBytes !== undefined && input.gpuVramFreeBytes >= 0
        ? Math.min(vramTotal, Math.floor(input.gpuVramFreeBytes))
        : vramTotal;
    // Evictable Ollama models may reside in VRAM or RAM; cap combined VRAM+RAM by physical ceiling.
    const combined = Math.min(vramTotal + safeRamCeiling, vramFree + safeRamAvail);
    return Math.max(0, combined);
  }

  return safeRamAvail;
}

/** Classifies whether a model requiring `requiredBytes` fits within `effectiveBudgetBytes`. */
export function evaluateMemoryFit(requiredBytes: number | undefined, effectiveBudgetBytes: number): OllamaMemoryFit {
  if (requiredBytes === undefined || !Number.isFinite(requiredBytes) || requiredBytes <= 0) return 'unknown';
  if (!Number.isFinite(effectiveBudgetBytes) || effectiveBudgetBytes <= 0) return 'insufficient';
  if (requiredBytes > effectiveBudgetBytes) return 'insufficient';
  if (requiredBytes > effectiveBudgetBytes * OLLAMA_TIGHT_MEMORY_RATIO) return 'tight';
  return 'fits';
}

export type OllamaPrepareGateOutcome =
  'allowed' | 'refused-busy' | 'refused-no-runtime' | 'refused-invalid-model' | 'refused-model-limit' | 'refused-insufficient-memory';

export interface OllamaPrepareGateInput {
  /** Current manager operation; anything other than `'idle'` refuses immediately (single-flight lock). */
  op: OllamaOpKind;
  /** Whether an Ollama runtime (managed or system) is installed/reachable. */
  runtimeReady: boolean;
  /** Whether the model tag passes `validOllamaModelName`. */
  modelNameValid: boolean;
  /** Whether the endpoint is already at `BACKEND_LIMITS.maxModels` and this model is not already connected. */
  atModelLimit: boolean;
  /** Whether memory is sufficient (true if fits/tight/unknown-pre-pull; false if insufficient). */
  memorySufficient: boolean;
}

/**
 * Single authoritative gate for starting an Ollama model preparation (pull + memory check + warm-up).
 * Modeled and proved in `bend/ollama.bend`.
 */
export function ollamaPrepareGate(input: OllamaPrepareGateInput): OllamaPrepareGateOutcome {
  if (input.op !== 'idle') return 'refused-busy';
  if (!input.runtimeReady) return 'refused-no-runtime';
  if (!input.modelNameValid) return 'refused-invalid-model';
  if (input.atModelLimit) return 'refused-model-limit';
  if (!input.memorySufficient) return 'refused-insufficient-memory';
  return 'allowed';
}

/**
 * Whether warm-up inference may run after pull/inspection.
 * Requires the model to be present locally, post-pull exact memory check to pass, and not cancelled.
 * Modeled and proved in `bend/ollama.bend`.
 */
export function ollamaMayWarmup(presentLocally: boolean, postPullMemoryOk: boolean, notCancelled: boolean): boolean {
  return presentLocally && postPullMemoryOk && notCancelled;
}

/**
 * Whether a prepared Ollama model may be committed as connected in `ModelBackendStore`.
 * Requires local presence, post-pull memory sufficiency, successful warm-up, and no cancellation.
 * Modeled and proved in `bend/ollama.bend`.
 */
export function ollamaMayCommitConnect(
  presentLocally: boolean,
  postPullMemoryOk: boolean,
  warmupSucceeded: boolean,
  notCancelled: boolean,
): boolean {
  return presentLocally && postPullMemoryOk && warmupSucceeded && notCancelled;
}

export type OllamaInstallGateOutcome = 'allowed' | 'refused-busy' | 'refused-not-user' | 'refused-unsupported';

/** Gate for one-click managed Ollama installation. Modeled and proved in `bend/ollama.bend`. */
export function ollamaInstallGate(op: OllamaOpKind, userInitiated: boolean, canInstall: boolean): OllamaInstallGateOutcome {
  if (!userInitiated) return 'refused-not-user';
  if (op !== 'idle') return 'refused-busy';
  if (!canInstall) return 'refused-unsupported';
  return 'allowed';
}

/** Whether a downloaded Ollama archive may be extracted & published (must pass pinned SHA-256 verification). */
export function ollamaMayPublishInstall(sha256Verified: boolean, probeSucceeded: boolean, notCancelled: boolean): boolean {
  return sha256Verified && probeSucceeded && notCancelled;
}

export type OllamaUninstallGateOutcome = 'allowed' | 'refused-busy' | 'refused-system' | 'refused-outside-data';

/**
 * Gate for removing Harness Relay's managed Ollama installation.
 * Refuses while busy, refuses for non-managed/system Ollama, and refuses paths outside Relay's data dir.
 * Modeled and proved in `bend/ollama.bend`.
 */
export function ollamaUninstallGate(op: OllamaOpKind, managedInstalled: boolean, insideRelayData: boolean): OllamaUninstallGateOutcome {
  if (op !== 'idle') return 'refused-busy';
  if (!managedInstalled) return 'refused-system';
  if (!insideRelayData) return 'refused-outside-data';
  return 'allowed';
}

/**
 * Gate for disconnecting a single connected Ollama model.
 * Refuses while uninstalling or while actively preparing that exact model.
 */
export function ollamaDisconnectAllowed(op: OllamaOpKind, preparingModel: string | undefined, targetModel: string): boolean {
  if (op === 'uninstalling') return false;
  if (op === 'preparing' && preparingModel && sameOllamaModel(preparingModel, targetModel)) return false;
  return true;
}

/** Adds `model` to `existing` connected models without duplicating an equivalent tag, preserving order. */
export function mergeConnectedOllamaModels(existing: readonly string[], model: string): string[] {
  const trimmed = model.trim();
  if (!trimmed) return [...existing];
  if (existing.some((m) => sameOllamaModel(m, trimmed))) return [...existing];
  return [...existing, trimmed];
}

/** Removes `model` (and any `:latest`-equivalent tag) from `existing` connected models, preserving the rest. */
export function removeConnectedOllamaModel(existing: readonly string[], model: string): string[] {
  const trimmed = model.trim();
  return existing.filter((m) => !sameOllamaModel(m, trimmed));
}

/** Formats bytes as a compact human-readable string (e.g. `7.2 GB`, `512 MB`). */
export function formatMemoryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${Math.round(bytes / MIB)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}
