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
const WAV_BYTES = Buffer.from(
  'RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00',
  'binary',
);
const WAV_B64 = WAV_BYTES.toString('base64');
const MP4_BYTES = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41', 'binary');
const MP4_B64 = MP4_BYTES.toString('base64');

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

describe('orchestrator native generated media (images, audio, video)', () => {
  it('persists tool-generated inline images, audio, and video in read-only mode, serves them via mediaRoots, and copies them on branch', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'codex-1', name: 'Codex', provider: 'codex', role: 'Studio' },
    ]);
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'tool_start', id: 'ig-1', name: 'ImageGeneration', detail: 'A watercolor fox' });
      o.onEvent({ type: 'tool_end', id: 'ig-1', ok: true, detail: 'A watercolor fox' });
      o.onEvent({ type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'A watercolor fox', toolId: 'ig-1' });
      o.onEvent({ type: 'tool_start', id: 'ag-1', name: 'text_to_speech', detail: 'Fox story' });
      o.onEvent({ type: 'tool_end', id: 'ag-1', ok: true, detail: 'Fox story' });
      o.onEvent({ type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', alt: 'Fox narration', toolId: 'ag-1' });
      o.onEvent({ type: 'tool_start', id: 'vg-1', name: 'generate_video', detail: 'Fox loop' });
      o.onEvent({ type: 'tool_end', id: 'vg-1', ok: true, detail: 'Fox loop' });
      o.onEvent({ type: 'media', kind: 'video', data: MP4_B64, mimeType: 'video/mp4', alt: 'Fox loop', toolId: 'vg-1' });
    };
    fake.reply = () => 'Here are the illustration, narration, and clip.';

    await orchestrator.send(conv.id, 'Make a watercolor fox pack');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    expect(reply.status).toBe('done');
    expect(reply.passed).toBe(false);
    const textPart = reply.parts.find((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text');
    expect(textPart?.text).toContain('Here are the illustration, narration, and clip.');

    const imgMatch = /!\[A watercolor fox\]\((generated-[a-f0-9]{16}\.png)\)/.exec(textPart?.text ?? '');
    const audMatch = /!\[Fox narration\]\((generated-[a-f0-9]{16}\.wav)\)/.exec(textPart?.text ?? '');
    const vidMatch = /!\[Fox loop\]\((generated-[a-f0-9]{16}\.mp4)\)/.exec(textPart?.text ?? '');
    expect(imgMatch).not.toBeNull();
    expect(audMatch).not.toBeNull();
    expect(vidMatch).not.toBeNull();

    const roots = mediaRoots(savedConv, reply, (id) => store.get(id));
    for (const [filename, expectedBytes] of [
      [imgMatch![1]!, PNG_BYTES],
      [audMatch![1]!, WAV_BYTES],
      [vidMatch![1]!, MP4_BYTES],
    ] as const) {
      const onDisk = join(attachmentsDir(conv.id), filename);
      expect(existsSync(onDisk)).toBe(true);
      expect(readFileSync(onDisk).equals(expectedBytes)).toBe(true);
      expect(resolveMedia(filename, roots)).toBeTruthy();
    }

    // Branching the conversation copies all generated media so the branch keeps them independently.
    const child = await orchestrator.branch(conv.id, reply.id);
    expect(existsSync(join(attachmentsDir(child.id), imgMatch![1]!))).toBe(true);
    expect(existsSync(join(attachmentsDir(child.id), audMatch![1]!))).toBe(true);
    expect(existsSync(join(attachmentsDir(child.id), vidMatch![1]!))).toBe(true);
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
        o.onEvent({ type: 'media', kind: 'image', path: savedPng, alt: 'Cat', toolId: 'ig-2' });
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

  it('preserves [ASK_USER] parsing before appending generated media and handles inline ACP image & audio chunks', async () => {
    runners.antigravity = { ...runners.claude, provider: 'antigravity' };
    const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'agy-1', name: 'Agy', provider: 'antigravity', role: 'Designer' },
    ]);
    fake.inTurn = async (_name, o) => {
      // Inline message chunk media (no toolId) streams immediately.
      o.onEvent({ type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'Draft mockup' });
      o.onEvent({ type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', alt: 'Voice note' });
    };
    fake.reply = () => 'Does this layout and voiceover sound right? [ASK_USER]';

    await orchestrator.send(conv.id, 'Mock up a hero section with audio');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    expect(reply.asked).toBe(true);
    const fullText = reply.parts
      .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(fullText).toMatch(/!\[Draft mockup\]\(generated-[a-f0-9]{16}\.png\)/);
    expect(fullText).toMatch(/!\[Voice note\]\(generated-[a-f0-9]{16}\.wav\)/);
    expect(fullText).toContain('Does this layout and voiceover sound right?');
    expect(fullText).not.toContain('[ASK_USER]');
  });

  it('rejects untrusted file paths outside allowed roots (including another provider dir), SVG payloads, and media kind mismatches', async () => {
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
        o.onEvent({ type: 'media', kind: 'image', path: outsidePng, alt: 'Exfil attempt', toolId: 't1' });
        o.onEvent({ type: 'media', kind: 'image', path: codexPng, alt: 'Cross-provider attempt', toolId: 't2' });
        o.onEvent({
          type: 'media',
          kind: 'image',
          data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64'),
          mimeType: 'image/svg+xml',
          alt: 'SVG attempt',
          toolId: 't3',
        });
        // Kind mismatch: declares image/png but carries WAV audio bytes.
        o.onEvent({
          type: 'media',
          kind: 'image',
          data: WAV_B64,
          mimeType: 'image/png',
          alt: 'Kind spoof',
          toolId: 't4',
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

  it('preserves generated media on aborted turns even when the reply ends with an unclosed <steps> tag', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const conv = withAgents({ permission: 'read-only', mode: 'roundtable', rounds: 1 }, [
      { id: 'c1', name: 'Codex', provider: 'codex', role: '' },
    ]);
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'text', text: 'Here is the draft.\n\n<steps>\n- Step 1' });
      o.onEvent({ type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'Draft art', toolId: 'ig-abort' });
      o.onEvent({ type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', alt: 'Draft audio', toolId: 'ag-abort' });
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
    expect(text).toMatch(/!\[Draft audio\]\(generated-[a-f0-9]{16}\.wav\)/);
  });

  it('enforces the 16-items-per-turn cap and keeps distinct media in order', async () => {
    runners.codex = { ...runners.claude, provider: 'codex' };
    const conv = withAgents({ permission: 'read-only', mode: 'roundtable', rounds: 1 }, [
      { id: 'c1', name: 'Codex', provider: 'codex', role: '' },
    ]);
    fake.inTurn = async (_name, o) => {
      for (let i = 0; i < 20; i++) {
        const uniquePng = Buffer.concat([PNG_BYTES, Buffer.from([i])]).toString('base64');
        o.onEvent({ type: 'media', kind: 'image', data: uniquePng, mimeType: 'image/png', alt: `Img ${i}`, toolId: `t-${i}` });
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

  it('preserves [ASK_USER] and <steps> when inline media (!toolId) arrives AFTER streamed text (Pi message_end / Claude assistant / ACP)', async () => {
    const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'claude-1', name: 'Claude', provider: 'claude', role: 'Designer' },
    ]);
    // Emit text ending with [ASK_USER] FIRST, then trailing inline media with no toolId.
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'text', text: 'Should we ship this animation? [ASK_USER]' });
      o.onEvent({ type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'Preview frame' });
      o.onEvent({ type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', alt: 'Chime' });
    };
    fake.reply = () => '';

    await orchestrator.send(conv.id, 'Preview with audio');
    await finish(conv.id);

    const savedConv = store.get(conv.id)!;
    const reply = agentMessages(savedConv).at(-1)!;
    expect(reply.asked).toBe(true);
    const fullText = reply.parts
      .filter((p): p is Extract<(typeof reply.parts)[number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(fullText).toContain('Should we ship this animation?');
    expect(fullText).not.toContain('[ASK_USER]');
    expect(fullText).toMatch(/!\[Preview frame\]\(generated-[a-f0-9]{16}\.png\)/);
    expect(fullText).toMatch(/!\[Chime\]\(generated-[a-f0-9]{16}\.wav\)/);

    // Also verify <steps> followed by trailing inline media still extracts the steps card cleanly.
    const conv2 = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'claude-2', name: 'Claude', provider: 'claude', role: 'Helper' },
    ]);
    fake.inTurn = async (_name, o) => {
      o.onEvent({ type: 'text', text: 'Done.\n\n<steps title="Try it">\n- Open the clip\n</steps>' });
      o.onEvent({ type: 'media', kind: 'video', data: MP4_B64, mimeType: 'video/mp4', alt: 'Demo clip' });
    };
    fake.reply = () => '';

    await orchestrator.send(conv2.id, 'Make demo');
    await finish(conv2.id);

    const reply2 = agentMessages(store.get(conv2.id)!).at(-1)!;
    expect(reply2.parts.some((p) => p.type === 'steps')).toBe(true);
    const text2 = reply2.parts
      .filter((p): p is Extract<(typeof reply2.parts)[number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(text2).not.toContain('<steps');
    expect(text2).toMatch(/!\[Demo clip\]\(generated-[a-f0-9]{16}\.mp4\)/);
  });

  it('removes persisted generated media from a failed resumed attempt when retrying fresh', async () => {
    const conv = withAgents({ mode: 'relay', permission: 'read-only' }, [
      { id: 'claude-1', name: 'Claude', provider: 'claude', role: 'Artist' },
    ]);
    // Turn 1 establishes a resumable session.
    fake.inTurn = undefined;
    fake.reply = () => 'Ready.';
    await orchestrator.send(conv.id, 'Hello');
    await finish(conv.id);

    // Turn 2: resumed attempt emits an image then fails with session-not-found (triggers fresh retry);
    // fresh attempt emits WAV audio and succeeds -> first attempt's PNG must be unlinked.
    let calls = 0;
    fake.inTurn = async (_name, o) => {
      calls++;
      if (calls === 1) {
        o.onEvent({ type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', alt: 'Stale', toolId: 't-stale' });
        throw new Error('session not found');
      }
      o.onEvent({ type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', alt: 'Fresh audio', toolId: 't-fresh' });
    };
    fake.reply = () => 'Recovered cleanly.';

    await orchestrator.send(conv.id, 'Generate audio');
    await finish(conv.id);

    expect(calls).toBe(2);
    const files = readdirSync(attachmentsDir(conv.id)).filter((f) => f.startsWith('generated-'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^generated-[a-f0-9]{16}\.wav$/);
  });
});
