import { createHash } from 'node:crypto';
import type { MemoryEmbeddingSettings, MemoryNote } from '../shared/types';
import type { Store } from './store';
import { getWslHostBridge } from './wslHostBridge';

/*
 * Optional local vector layer for long-term memory (P1 M1b):
 * - OFF by default (`enabled: false`).
 * - Zero ONNX runtime, zero cloud calls: strictly restricted to loopback endpoints
 *   (`127.0.0.1`, `localhost`, `[::1]`) via existing Ollama or OpenAI-compatible local server.
 * - Any misconfiguration, non-loopback URL, timeout, or offline error fails cleanly back to M1a.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Strictly validate that an embedding endpoint URL targets loopback only (local-first invariant). */
export function isLoopbackEmbeddingUrl(raw: string | undefined): boolean {
  if (!raw || !raw.trim()) return false;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Cosine similarity between two equal-length vectors (returns 0 on mismatch or zero norm). */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i]!;
    const bv = b[i]!;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export const embeddingTextHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

export type EmbedFetchFn = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/**
 * Local-only embedding client + SQLite vector store wrapper.
 * Never throws during recall: returns `[]` on disabled, non-loopback, offline, or model mismatch.
 */
export class LocalMemoryEmbeddings {
  private backfilling = false;

  constructor(
    private readonly store: Store,
    private readonly fetcher: EmbedFetchFn = (url, init) => fetch(url, init),
  ) {}

  /** Request a single embedding vector from a validated loopback Ollama or OpenAI-compatible server. */
  async embed(cfg: MemoryEmbeddingSettings, text: string, timeoutMs = 4000): Promise<number[] | undefined> {
    if (!cfg.enabled || !cfg.model.trim() || !isLoopbackEmbeddingUrl(cfg.baseUrl)) return undefined;
    const rawBase = cfg.baseUrl.trim().replace(/\/+$/, '');
    const bridge = getWslHostBridge();
    const base = bridge?.connected() ? await bridge.forwardLoopbackUrl(rawBase) : rawBase;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      if (cfg.provider === 'ollama') {
        const res = await this.fetcher(`${base}/api/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: cfg.model.trim(), prompt: text }),
          redirect: 'error',
          signal: ctrl.signal,
        });
        if (!res.ok) return undefined;
        const body = (await res.json()) as { embedding?: unknown };
        if (!Array.isArray(body.embedding) || !body.embedding.every((x) => typeof x === 'number' && Number.isFinite(x))) {
          return undefined;
        }
        return body.embedding as number[];
      }
      const endpoint = base.endsWith('/v1') ? `${base}/embeddings` : `${base}/v1/embeddings`;
      const res = await this.fetcher(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cfg.model.trim(), input: text }),
        redirect: 'error',
        signal: ctrl.signal,
      });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { data?: { embedding?: unknown }[] };
      const vec = body.data?.[0]?.embedding;
      if (!Array.isArray(vec) || !vec.every((x) => typeof x === 'number' && Number.isFinite(x))) return undefined;
      return vec as number[];
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Ensure cached embeddings for `notes` match `cfg.model` and current note text, then return cosine-ranked
   * top-K hits over `candidateIds`. Clears stale embeddings automatically when the model changes.
   * Always fails safely to `[]` so lexical M1a recall is never interrupted.
   */
  async search(
    cfg: MemoryEmbeddingSettings | undefined,
    query: string,
    candidates: readonly MemoryNote[],
    opts?: { limit?: number; minScore?: number },
  ): Promise<{ id: string; score: number }[]> {
    if (!cfg?.enabled || !query.trim() || !candidates.length) return [];
    if (!isLoopbackEmbeddingUrl(cfg.baseUrl)) return [];
    const model = cfg.model.trim();
    if (!model) return [];

    const queryVec = await this.embed(cfg, query);
    if (!queryVec || !queryVec.length) return [];

    // Model or dimension change: purge mismatched cached embeddings so they rebuild cleanly.
    this.store.pruneMismatchedEmbeddings(model, queryVec.length);

    const cached = this.store.memoryEmbeddingsByIds(candidates.map((n) => n.id));
    const missing: MemoryNote[] = [];
    const scored: { id: string; score: number }[] = [];
    const minScore = opts?.minScore ?? 0.35;

    for (const n of candidates) {
      const h = embeddingTextHash(n.text);
      const row = cached.get(n.id);
      if (row && row.model === model && row.dim === queryVec.length && row.textHash === h) {
        const sim = cosineSimilarity(queryVec, row.vector);
        if (sim >= minScore) scored.push({ id: n.id, score: sim });
      } else {
        missing.push(n);
      }
    }

    // Opportunistically compute a small batch synchronously (up to 16) when cold, then backfill rest in background.
    const syncBatch = missing.slice(0, 16);
    for (const n of syncBatch) {
      const vec = await this.embed(cfg, n.text);
      if (!vec || vec.length !== queryVec.length) break;
      this.store.saveMemoryEmbedding(n.id, model, vec, embeddingTextHash(n.text));
      const sim = cosineSimilarity(queryVec, vec);
      if (sim >= minScore) scored.push({ id: n.id, score: sim });
    }
    if (missing.length > syncBatch.length) {
      this.scheduleBackfill(cfg, missing.slice(syncBatch.length));
    }

    scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
    return scored.slice(0, opts?.limit ?? 12);
  }

  /** Background backfill for un-embedded active notes; silently aborts on any endpoint error. */
  scheduleBackfill(cfg: MemoryEmbeddingSettings, notes: readonly MemoryNote[]): void {
    if (this.backfilling || !cfg.enabled || !isLoopbackEmbeddingUrl(cfg.baseUrl) || !notes.length) return;
    this.backfilling = true;
    const model = cfg.model.trim();
    void (async () => {
      try {
        for (const n of notes) {
          if (n.state !== 'active') continue;
          const vec = await this.embed(cfg, n.text);
          if (!vec || !vec.length) break;
          this.store.saveMemoryEmbedding(n.id, model, vec, embeddingTextHash(n.text));
        }
      } finally {
        this.backfilling = false;
      }
    })();
  }
}
