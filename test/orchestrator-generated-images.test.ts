import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig, ConversationSettings } from '../src/shared/types';
import { AgentRunError } from '../src/server/agents/types';
import {
  agentMessages,
  attachmentsDir,
  conversation,
  fake,
  finish,
  mediaRoots,
  orchestrator,
  resolveMedia,
  root,
  runners,
  store,
} from './orchestrator-harness';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const PNG_B64 = PNG_BYTES.toString('base64');

const origCodex = runners.codex;
const origAgy = runners.antigravity;

function withAgents(settings: Partial<ConversationSettings>, list: AgentConfig[]) {
  const base = conversation(settings);
  const conv = {
    ...base,
    id: `conv-gen-${Math.random().toString(36).slice(2)}`,
    agents: list,
  };
  store.create(conv);
  return conv;
}

afterEach(() => {
  runners.codex = origCodex;
  runners.antigravity = origAgy;
});

describe('orchestrator native generated images', () => {
  it('persists tool-generated inline images in read-only mode, serves them via mediaRoots, and copies them on branch', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'codex-1', name: 'Codex', provider: 'codex', role: 'Illustrator' },
    ]);
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'tool_start', id: 'ig-1', name: 'ImageGeneration', detail: 'A watercolor fox' });
      o.onEvent({ type: 'tool_end', id: 'ig-1', ok: true, detail: 'A watercolor fox' });
      o.onEvent({ type: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'A watercolor fox', toolId: 'ig-1' });
    };
    fake.reply = () => 'Here is the illustration I generated.';

    await orchestrator.send(conv.id, 'Draw a watercolor fox');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    expect(reply.status).toBe('done');
    expect(reply.passed).toBe(false);
    const textPart = reply.parts.find((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text');
    expect(textPart?.text).toContain('Here is the illustration I generated.');
    const match = /!\[A watercolor fox\]\((generated-[a-f0-9]{16}\.png)\)/.exec(textPart?.text ?? '');
    expect(match).not.toBeNull();
    const filename = match![1]!;

    // File exists in attachmentsDir and resolves through mediaRoots (used by /media and share.ts).
    const onDisk = join(attachmentsDir(conv.id), filename);
    expect(existsSync(onDisk)).toBe(true);
    expect(readFileSync(onDisk).equals(PNG_BYTES)).toBe(true);
    expect(
      resolveMedia(
        filename,
        mediaRoots(savedConv, reply, (id) => store.get(id)),
      ),
    ).toBeTruthy();

    // Branching the conversation copies the generated image so the branch keeps it independently.
    const child = await orchestrator.branch(conv.id, reply.id);
    expect(existsSync(join(attachmentsDir(child.id), filename))).toBe(true);
  });

  it('reads Codex fileId+savedPath from CODEX_HOME/generated_images and rewrites external Markdown links in-place without duplicating', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const codexHome = join(root, `codex-home-${Date.now()}`);
    const genDir = join(codexHome, 'generated_images');
    mkdirSync(genDir, { recursive: true });
    const savedPng = join(genDir, 'cat_01.png');
    writeFileSync(savedPng, PNG_BYTES);
    const prevCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;

    try {
      const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
        { id: 'codex-1', name: 'Codex', provider: 'codex', role: 'Illustrator' },
      ]);
      fake.inTurn = async (_name, o) => {
        o.onEvent({ type: 'tool_start', id: 'ig-2', name: 'ImageGeneration' });
        o.onEvent({ type: 'tool_end', id: 'ig-2', ok: true, output: savedPng });
        // No inline base64 `data`, only `path` (Codex 0.166+ fileId + savedPath mode).
        o.onEvent({ type: 'image', path: savedPng, alt: 'Cat', toolId: 'ig-2' });
      };
      // Codex embeds its external savedPath in prose; Harness Relay must rewrite it to the persisted file without duplicating.
      fake.reply = () => `Generated:\n\n![Cat](${savedPng})`;

      await orchestrator.send(conv.id, '$imagegen a cat');
      await finish(conv.id);

      const savedConv = store.get(conv.id)!;
      const reply = agentMessages(savedConv).at(-1)!;
      const text = reply.parts
        .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
      expect(text).not.toContain(savedPng);
      const embeds = [...text.matchAll(/!\[Cat\]\((generated-[a-f0-9]{16}\.png)\)/g)];
      expect(embeds).toHaveLength(1);
      expect(
        resolveMedia(
          embeds[0]![1]!,
          mediaRoots(savedConv, reply, (id) => store.get(id)),
        ),
      ).toBeTruthy();
    } finally {
      if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodexHome;
    }
  });

  it('preserves [ASK_USER] parsing before appending generated images and handles inline ACP image chunks', async () => {
    runners.antigravity = { ...runners.claude, provider: 'antigravity' };
    const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'agy-1', name: 'Agy', provider: 'antigravity', role: 'Designer' },
    ]);
    fake.inTurn = async (_name, o) => {
      // Inline message chunk image (no toolId) streams immediately.
      o.onEvent({ type: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'Draft mockup' });
    };
    fake.reply = () => 'Does this layout look right? [ASK_USER]';

    await orchestrator.send(conv.id, 'Mock up a hero section');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    expect(reply.asked).toBe(true);
    const fullText = reply.parts
      .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(fullText).toMatch(/!\[Draft mockup\]\(generated-[a-f0-9]{16}\.png\)/);
    expect(fullText).toContain('Does this layout look right?');
    expect(fullText).not.toContain('[ASK_USER]');
  });

  it('rejects untrusted file paths outside allowed roots (including another provider dir) and SVG payloads', async () => {
    const codexHome = join(root, `codex-home-untrusted-${Date.now()}`);
    const genDir = join(codexHome, 'generated_images');
    mkdirSync(genDir, { recursive: true });
    const codexPng = join(genDir, 'codex_only.png');
    writeFileSync(codexPng, PNG_BYTES);
    const outsidePng = join(root, `secret-${Date.now()}.png`);
    writeFileSync(outsidePng, PNG_BYTES);
    const prevCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;

    try {
      const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
        { id: 'claude-1', name: 'Claude', provider: 'claude', role: 'Helper' },
      ]);
      fake.inTurn = async (_name, o) => {
        o.onEvent({ type: 'image', path: outsidePng, alt: 'Exfil attempt', toolId: 't1' });
        o.onEvent({ type: 'image', path: codexPng, alt: 'Cross-provider attempt', toolId: 't2' });
        o.onEvent({
          type: 'image',
          data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64'),
          mimeType: 'image/svg+xml',
          alt: 'SVG attempt',
          toolId: 't3',
        });
      };
      fake.reply = () => 'Done.';

      await orchestrator.send(conv.id, 'Check');
      await finish(conv.id);

      const savedConv = store.get(conv.id)!;
      const reply = agentMessages(savedConv).at(-1)!;
      const text = reply.parts
        .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
      expect(text).toBe('Done.');
      expect(text).not.toContain('generated-');
    } finally {
      if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodexHome;
    }
  });

  it('preserves generated images on aborted turns even when the reply ends with an unclosed <steps> tag', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const conv = withAgents({ permission: 'read-only', mode: 'roundtable', rounds: 1 }, [
      { id: 'c1', name: 'Codex', provider: 'codex', role: '' },
    ]);
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'text', text: 'Here is the draft.\n\n<steps>\n- Step 1' });
      o.onEvent({ type: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'Draft art', toolId: 'ig-abort' });
      throw new AgentRunError('stopped', true);
    };

    await orchestrator.send(conv.id, 'Draw and stop');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    expect(reply.status).toBe('aborted');
    const text = reply.parts
      .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(text).not.toContain('<steps>');
    expect(text).toMatch(/!\[Draft art\]\(generated-[a-f0-9]{16}\.png\)/);
  });

  it('enforces the 16-images-per-turn cap and keeps distinct images in order', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const conv = withAgents({ permission: 'read-only', mode: 'roundtable', rounds: 1 }, [
      { id: 'c1', name: 'Codex', provider: 'codex', role: '' },
    ]);
    fake.inTurn = async (_name, o) => {
      for (let i = 0; i < 20; i++) {
        const uniquePng = Buffer.concat([PNG_BYTES, Buffer.from([i])]).toString('base64');
        o.onEvent({ type: 'image', data: uniquePng, mimeType: 'image/png', alt: `Img ${i}`, toolId: `t-${i}` });
      }
    };
    fake.reply = () => 'All generated.';

    await orchestrator.send(conv.id, 'Generate 20 images');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    const text = reply.parts
      .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    const matches = [...text.matchAll(/generated-[a-f0-9]{16}\.png/g)];
    expect(matches).toHaveLength(16);
    expect(readdirSync(attachmentsDir(conv.id)).filter((f) => f.startsWith('generated-'))).toHaveLength(16);
  });
});
