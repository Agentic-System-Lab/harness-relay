import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/shared/types';
import { createAcpUpdateHandler } from '../src/server/agents/acpTurn';
import { createAntigravityUpdateHandler } from '../src/server/agents/antigravity';
import { createClaudeParser } from '../src/server/agents/claude';
import { clineUpdate } from '../src/server/agents/cline';
import { createCodexUpdateHandler, describeCodexItem } from '../src/server/agents/codex';
import { createCopilotUpdateHandler } from '../src/server/agents/copilot';
import { createGrokUpdateHandler } from '../src/server/agents/grok';
import {
  extractContentImages,
  extractToolImages,
  isGatewayToolName,
  isImageGenerationToolName,
  isReadOnlyImageTool,
  shouldEmitToolImages,
} from '../src/server/agents/images';
import { createMuseUpdateHandler } from '../src/server/agents/muse';
import { openhandsToolResult } from '../src/server/agents/openhands';
import { createPiEventHandler } from '../src/server/agents/pi';
import type { AgentEvent } from '../src/server/agents/types';
import { copyShownFiles, attachmentsDir } from '../src/server/attachments';
import { openDatabase } from '../src/server/db';
import {
  GENERATED_IMAGE_LIMITS,
  allowedGeneratedImageRoots,
  decodeInlineGeneratedImage,
  finalizeGeneratedImages,
  formatGeneratedImageMarkdown,
  persistGeneratedImage,
  resolveGeneratedImageFile,
  sniffRasterImage,
} from '../src/server/generatedImages';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const PNG_B64 = PNG_BYTES.toString('base64');
const PNG_BYTES_2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x53]);
const PNG_B64_2 = PNG_BYTES_2.toString('base64');
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF89_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const WEBP_BYTES = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'binary');
const AVIF_BYTES = Buffer.from('\x00\x00\x00\x1cftypavif\x00\x00\x00\x00', 'binary');

describe('generated image security & persistence (generatedImages.ts)', () => {
  it('sniffs all supported raster formats and rejects non-raster/SVG payloads', () => {
    expect(sniffRasterImage(PNG_BYTES)).toEqual({ mimeType: 'image/png', ext: 'png' });
    expect(sniffRasterImage(JPEG_BYTES)).toEqual({ mimeType: 'image/jpeg', ext: 'jpg' });
    expect(sniffRasterImage(GIF89_BYTES)).toEqual({ mimeType: 'image/gif', ext: 'gif' });
    expect(sniffRasterImage(WEBP_BYTES)).toEqual({ mimeType: 'image/webp', ext: 'webp' });
    expect(sniffRasterImage(AVIF_BYTES)).toEqual({ mimeType: 'image/avif', ext: 'avif' });
    expect(sniffRasterImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeUndefined();
    expect(sniffRasterImage(Buffer.from('<html><script>alert(1)</script></html>'))).toBeUndefined();
    expect(sniffRasterImage(Buffer.from([0x89, 0x50]))).toBeUndefined();
  });

  it('decodes valid inline base64 and data URLs, rejecting SVG, remote URLs, bad magic, and oversized payloads', () => {
    expect(decodeInlineGeneratedImage(PNG_B64, 'image/png')?.ext).toBe('png');
    expect(decodeInlineGeneratedImage(`data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`)?.ext).toBe('jpg');
    expect(decodeInlineGeneratedImage(JPEG_BYTES.toString('base64'), 'image/jpg')?.ext).toBe('jpg');
    // Rejects SVG even when wrapped in a data URL.
    expect(decodeInlineGeneratedImage(`data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`)).toBeUndefined();
    // Rejects declared SVG MIME even if bytes are PNG.
    expect(decodeInlineGeneratedImage(PNG_B64, 'image/svg+xml')).toBeUndefined();
    // Rejects remote URLs.
    expect(decodeInlineGeneratedImage('https://evil.example/a.png', 'image/png')).toBeUndefined();
    // Rejects non-image bytes with image/png MIME.
    expect(decodeInlineGeneratedImage(Buffer.from('hello world').toString('base64'), 'image/png')).toBeUndefined();
    // Rejects malformed base64.
    expect(decodeInlineGeneratedImage('not!valid!base64', 'image/png')).toBeUndefined();
    // Enforces size limit.
    expect(decodeInlineGeneratedImage(PNG_B64, 'image/png', 8)).toBeUndefined();
  });

  it('computes strictly scoped allowedGeneratedImageRoots per provider', () => {
    const codexRoots = allowedGeneratedImageRoots({
      provider: 'codex',
      cwd: '/repo',
      addDirs: ['/extra'],
      env: { CODEX_HOME: '/custom/codex-home' },
      home: '/home/u',
    });
    expect(codexRoots).toEqual(['/repo', '/extra', join('/custom/codex-home', 'generated_images')]);

    const agyRoots = allowedGeneratedImageRoots({
      provider: 'antigravity',
      cwd: '/repo',
      env: {},
      sessionId: 'conv-123',
      home: '/home/u',
    });
    expect(agyRoots).toEqual(['/repo', join('/home/u', '.gemini', 'antigravity', 'brain', 'conv-123')]);

    // Unsafe sessionId with traversal must never be added.
    const unsafeAgy = allowedGeneratedImageRoots({
      provider: 'antigravity',
      cwd: '/repo',
      env: {},
      sessionId: '../other',
      home: '/home/u',
    });
    expect(unsafeAgy).toEqual(['/repo']);

    // Other providers get workspace roots only.
    expect(allowedGeneratedImageRoots({ provider: 'claude', cwd: '/repo', home: '/home/u' })).toEqual(['/repo']);
  });

  it('validates file-backed generated images with root containment, symlink checks, .git exclusion, and caps', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'relay-genimg-'));
    try {
      const codexGen = join(tmp, '.codex', 'generated_images');
      const outside = join(tmp, 'outside');
      const gitDir = join(codexGen, '.git');
      const outDir = join(tmp, 'attachments');
      mkdirSync(codexGen, { recursive: true });
      mkdirSync(outside, { recursive: true });
      mkdirSync(gitDir, { recursive: true });

      const good = join(codexGen, 'img_1.png');
      const secret = join(outside, 'secret.png');
      const inGit = join(gitDir, 'git.png');
      const badMagic = join(codexGen, 'spoof.png');
      writeFileSync(good, PNG_BYTES);
      writeFileSync(secret, PNG_BYTES);
      writeFileSync(inGit, PNG_BYTES);
      writeFileSync(badMagic, Buffer.from('<svg></svg>'));

      // Valid file inside Codex generated_images (including tilde expansion).
      const resolved = resolveGeneratedImageFile('~/.codex/generated_images/img_1.png', [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp);
      expect(resolved?.ext).toBe('png');
      expect(resolved?.bytes.equals(PNG_BYTES)).toBe(true);

      // Outside root, .git, NUL byte, UNC path, bad magic are all refused.
      expect(resolveGeneratedImageFile(secret, [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp)).toBeUndefined();
      expect(resolveGeneratedImageFile(inGit, [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp)).toBeUndefined();
      expect(resolveGeneratedImageFile(`${good}\0.png`, [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp)).toBeUndefined();
      expect(resolveGeneratedImageFile('\\\\host\\share\\a.png', [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp)).toBeUndefined();
      expect(resolveGeneratedImageFile(badMagic, [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp)).toBeUndefined();

      if (process.platform !== 'win32') {
        const escapeLink = join(codexGen, 'escape.png');
        symlinkSync(secret, escapeLink);
        expect(resolveGeneratedImageFile(escapeLink, [codexGen], GENERATED_IMAGE_LIMITS.maxBytes, tmp)).toBeUndefined();
      }

      // Persisting writes owner-only file with server-generated filename.
      const saved = persistGeneratedImage(
        { path: good, alt: 'A watercolor [cat]\nwith brackets' },
        { dir: outDir, allowedPathRoots: [codexGen], alreadySavedCount: 0, home: tmp },
      );
      expect(saved?.filename).toMatch(/^generated-[a-f0-9]{16}\.png$/);
      expect(existsSync(join(outDir, saved!.filename))).toBe(true);
      if (process.platform !== 'win32') {
        expect(statSync(join(outDir, saved!.filename)).mode & 0o777).toBe(0o600);
      }

      // Per-turn count cap enforced.
      expect(
        persistGeneratedImage(
          { data: PNG_B64, mimeType: 'image/png' },
          { dir: outDir, allowedPathRoots: [codexGen], alreadySavedCount: GENERATED_IMAGE_LIMITS.maxPerTurn },
        ),
      ).toBeUndefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('sanitizes alt text and reconciles, rewrites external savedPaths, and deduplicates reply Markdown', () => {
    expect(formatGeneratedImageMarkdown('generated-0123456789abcdef.png', 'A [cat]\nwith \\slashes')).toBe(
      '![A cat with slashes](generated-0123456789abcdef.png)',
    );
    expect(formatGeneratedImageMarkdown('generated-0123456789abcdef.png', '   ')).toBe(
      '![Generated image](generated-0123456789abcdef.png)',
    );

    const tmp = mkdtempSync(join(tmpdir(), 'relay-finalize-'));
    try {
      const cwd = join(tmp, 'repo');
      const att = join(tmp, 'attachments');
      const codexGen = join(tmp, '.codex', 'generated_images');
      mkdirSync(join(cwd, 'out'), { recursive: true });
      mkdirSync(att, { recursive: true });
      mkdirSync(codexGen, { recursive: true });

      const wsPng = join(cwd, 'out', 'existing.png');
      const extPng = join(codexGen, 'cat.png');
      writeFileSync(wsPng, PNG_BYTES);
      writeFileSync(extPng, PNG_BYTES_2);

      const saved1 = persistGeneratedImage(
        { data: PNG_B64, path: wsPng, alt: 'Workspace cat' },
        { dir: att, allowedPathRoots: [cwd, codexGen], alreadySavedCount: 0, home: tmp },
      )!;
      const saved2 = persistGeneratedImage(
        { path: extPng, alt: 'External cat' },
        { dir: att, allowedPathRoots: [cwd, codexGen], alreadySavedCount: 1, home: tmp },
      )!;

      // Case 1: Agent embeds workspace image + external ~/.codex image; fenced code untouched.
      const msg: Pick<ChatMessage, 'parts'> = {
        parts: [
          {
            type: 'text',
            text: [
              'Workspace copy: ![ws](out/existing.png)',
              'External path: ![ext](~/.codex/generated_images/cat.png)',
              '```md',
              '![code](~/.codex/generated_images/cat.png)',
              '```',
            ].join('\n'),
          },
        ],
      };
      const changed = finalizeGeneratedImages(msg, [saved1, saved2], [cwd, att], tmp);
      expect(changed).toBe(true);
      const text = (msg.parts[0] as { type: 'text'; text: string }).text;
      // External path rewritten in-place to persisted generated filename.
      expect(text).toContain(`![ext](${saved2.filename})`);
      // Fenced code block NOT rewritten.
      expect(text).toContain('![code](~/.codex/generated_images/cat.png)');
      // Neither saved1 (already shown via out/existing.png) nor saved2 (rewritten) is duplicated.
      expect(text).not.toContain(saved1.filename);
      expect(text.split(saved2.filename)).toHaveLength(2);

      // Case 2: Image-only turn (no text part at all) creates a text part with the image.
      const imgOnly: Pick<ChatMessage, 'parts'> = { parts: [{ type: 'tool', id: 'ig-1', name: 'ImageGeneration', status: 'done' }] };
      expect(finalizeGeneratedImages(imgOnly, [saved2], [cwd, att], tmp)).toBe(true);
      expect(imgOnly.parts).toHaveLength(2);
      expect(imgOnly.parts[1]).toEqual({ type: 'text', text: `![External cat](${saved2.filename})` });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('copies persisted generated images when branching a conversation via copyShownFiles', async () => {
    const fromId = `gen-from-${Date.now()}`;
    const toId = `gen-to-${Date.now()}`;
    const fromDir = attachmentsDir(fromId);
    const toDir = attachmentsDir(toId);
    try {
      mkdirSync(fromDir, { recursive: true });
      const file = 'generated-abcdef0123456789.png';
      writeFileSync(join(fromDir, file), PNG_BYTES);
      const messages: ChatMessage[] = [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          parts: [{ type: 'text', text: `Here it is:\n\n![Cat](${file})` }],
          createdAt: Date.now(),
          status: 'done',
        },
      ];
      await copyShownFiles(fromId, toId, messages);
      expect(existsSync(join(toDir, file))).toBe(true);
      expect(readFileSync(join(toDir, file)).equals(PNG_BYTES)).toBe(true);
    } finally {
      rmSync(fromDir, { recursive: true, force: true });
      rmSync(toDir, { recursive: true, force: true });
    }
  });
});

describe('tool filter & content image extraction (agents/images.ts)', () => {
  it('filters out read/inspection tools and Harness Relay gateway tools while allowing image generators', () => {
    expect(isReadOnlyImageTool('Read')).toBe(true);
    expect(isReadOnlyImageTool('read_image')).toBe(true);
    expect(isReadOnlyImageTool('view_image')).toBe(true);
    expect(isReadOnlyImageTool('view_file', 'read')).toBe(true);
    expect(isReadOnlyImageTool('mcp__fs__read_file')).toBe(true);
    expect(isReadOnlyImageTool('generate_image', 'other')).toBe(false);

    expect(isGatewayToolName('harness-relay:browser_screenshot')).toBe(true);
    expect(isGatewayToolName('mcp__harness-relay__computer_screenshot')).toBe(true);
    expect(isGatewayToolName('preview_observe')).toBe(true);
    expect(isGatewayToolName('mcp__imagegen__generate_image')).toBe(false);

    expect(isImageGenerationToolName('generate_image')).toBe(true);
    expect(isImageGenerationToolName('mcp__nano__create_image')).toBe(true);
    expect(isImageGenerationToolName('image_gen')).toBe(true);
    expect(isImageGenerationToolName('shell')).toBe(false);

    expect(shouldEmitToolImages('Read')).toBe(false);
    expect(shouldEmitToolImages('harness-relay:browser_screenshot')).toBe(false);
    expect(shouldEmitToolImages('mcp__dalle__generate_image')).toBe(true);
  });

  it('extracts ACP, MCP, Anthropic, resource blob, and OpenCode file data URLs while ignoring SVG and remote URLs', () => {
    const imgs = extractContentImages([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      {
        type: 'content',
        content: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: JPEG_BYTES.toString('base64') } },
      },
      { type: 'resource', resource: { blob: WEBP_BYTES.toString('base64'), mimeType: 'image/webp' } },
      { type: 'file', url: `data:image/gif;base64,${GIF89_BYTES.toString('base64')}`, filename: 'anim.gif' },
      // Ignored: SVG and remote URL.
      { type: 'image', data: Buffer.from('<svg></svg>').toString('base64'), mimeType: 'image/svg+xml' },
      { type: 'image', data: 'https://example.com/remote.png', mimeType: 'image/png' },
    ]);
    expect(imgs).toHaveLength(4);
    expect(imgs.map((i) => i.mimeType)).toEqual(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    expect(imgs[3]?.alt).toBe('anim.gif');

    // Explicit image-generation tool extracts saved path from rawOutput when no inline block exists.
    const pathImg = extractToolImages({ name: 'generate_image', rawOutput: { savedPath: '/tmp/out.png' } });
    expect(pathImg).toEqual([{ path: '/tmp/out.png' }]);
    // Non-image-generation tool does NOT grab arbitrary `rawOutput.path`.
    expect(extractToolImages({ name: 'write_file', rawOutput: { path: '/tmp/out.png' } })).toEqual([]);
  });
});

describe('all coding agent adapters emit normalized outbound image events', () => {
  it('Codex: handles imageGeneration (inline base64, fileId+savedPath without result, failure) and MCP image tools', () => {
    const events: AgentEvent[] = [];
    const h = createCodexUpdateHandler((e) => events.push(e));
    h.main('thr-1');

    expect(describeCodexItem({ type: 'imageGeneration', revisedPrompt: 'A red fox' })).toEqual({
      name: 'ImageGeneration',
      detail: 'A red fox',
    });

    // 1. Inline base64 result + revisedPrompt.
    h.handle('item/started', { threadId: 'thr-1', item: { id: 'ig-1', type: 'imageGeneration', status: 'in_progress' } });
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: {
        id: 'ig-1',
        type: 'imageGeneration',
        status: 'completed',
        revisedPrompt: 'A red fox in snow',
        result: PNG_B64,
        savedPath: '/home/u/.codex/generated_images/fox.png',
      },
    });
    const end1 = events.find((e) => e.type === 'tool_end' && e.id === 'ig-1');
    expect(end1).toMatchObject({ type: 'tool_end', id: 'ig-1', ok: true, detail: 'A red fox in snow' });
    // Raw base64 must never leak into tool_end.output.
    expect((end1 as Extract<AgentEvent, { type: 'tool_end' }>).output).not.toContain(PNG_B64);
    expect(events.find((e) => e.type === 'image' && e.toolId === 'ig-1')).toEqual({
      type: 'image',
      data: PNG_B64,
      path: '/home/u/.codex/generated_images/fox.png',
      alt: 'A red fox in snow',
      toolId: 'ig-1',
    });

    // 2. Codex 0.166+ fileId + savedPath with no inline result.
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: {
        id: 'ig-2',
        type: 'imageGeneration',
        status: 'completed',
        fileId: 'file_abc',
        savedPath: '/home/u/.codex/generated_images/owl.png',
        revisedPrompt: 'An owl',
      },
    });
    expect(events.find((e) => e.type === 'image' && e.toolId === 'ig-2')).toEqual({
      type: 'image',
      path: '/home/u/.codex/generated_images/owl.png',
      alt: 'An owl',
      toolId: 'ig-2',
    });

    // 3. Failed imageGeneration emits tool_end ok:false and NO image event.
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: { id: 'ig-3', type: 'imageGeneration', status: 'failed', error: { message: 'policy violation' } },
    });
    expect(events.find((e) => e.type === 'tool_end' && e.id === 'ig-3')).toMatchObject({
      type: 'tool_end',
      ok: false,
      error: 'policy violation',
    });
    expect(events.some((e) => e.type === 'image' && e.toolId === 'ig-3')).toBe(false);

    // 4. External MCP tool returning image content emits image; gateway screenshot tool does not.
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: {
        id: 'mcp-1',
        type: 'mcpToolCall',
        server: 'imagen',
        tool: 'generate',
        status: 'completed',
        result: { content: [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }] },
      },
    });
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: {
        id: 'mcp-gw',
        type: 'mcpToolCall',
        server: 'harness-relay',
        tool: 'browser_screenshot',
        status: 'completed',
        result: { content: [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }] },
      },
    });
    expect(events.some((e) => e.type === 'image' && e.toolId === 'mcp-1')).toBe(true);
    expect(events.some((e) => e.type === 'image' && e.toolId === 'mcp-gw')).toBe(false);
  });

  it('Claude Code: emits images from MCP tool_result and assistant blocks, skipping Read and gateway tools', () => {
    const events: AgentEvent[] = [];
    const p = createClaudeParser((e) => events.push(e));

    // MCP image generation tool -> emitted.
    p.handle(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'mcp__imagen__generate_image', input: {} }] },
      }),
    );
    p.handle(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64 } }],
            },
          ],
        },
      }),
    );

    // Built-in Read tool -> skipped.
    p.handle(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm2', content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a.png' } }] },
      }),
    );
    p.handle(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't2',
              content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64 } }],
            },
          ],
        },
      }),
    );

    // Direct assistant image block -> emitted.
    p.handle(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm3', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64_2 } }] },
      }),
    );

    const imgs = events.filter((e): e is Extract<AgentEvent, { type: 'image' }> => e.type === 'image');
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toMatchObject({ data: PNG_B64, mimeType: 'image/png', toolId: 't1' });
    expect(imgs[1]).toMatchObject({ data: PNG_B64_2, mimeType: 'image/png' });
    expect(imgs[1]?.toolId).toBeUndefined();
  });

  it('Antigravity, Grok, Copilot, Muse: emit images from ACP agent_message_chunk and completed tool calls', () => {
    // Antigravity: message chunk + generate_image rawOutput savedPath + skipped view_file.
    const agyEvents: AgentEvent[] = [];
    const agy = createAntigravityUpdateHandler((e) => agyEvents.push(e));
    agy.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    agy.handle({ sessionUpdate: 'tool_call', toolCallId: 'a1', name: 'generate_image', kind: 'other', status: 'in_progress' });
    agy.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'a1', status: 'completed', rawOutput: { savedPath: '/brain/out.png' } });
    agy.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'a2',
      name: 'view_file',
      kind: 'read',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } }],
    });
    expect(agyEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'image', path: '/brain/out.png', toolId: 'a1' },
    ]);

    // Grok: message chunk + tool call (and subagent child tool call skipped).
    const grokEvents: AgentEvent[] = [];
    const grok = createGrokUpdateHandler((e) => grokEvents.push(e));
    grok.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    grok.handle({ sessionUpdate: 'tool_call', toolCallId: 'g1', title: 'generate_image', kind: 'other', status: 'in_progress' });
    grok.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'g1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64_2, mimeType: 'image/png' } }],
    });
    expect(grokEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 'g1' },
    ]);

    // Copilot: message chunk + tool call.
    const copEvents: AgentEvent[] = [];
    const cop = createCopilotUpdateHandler((e) => copEvents.push(e));
    cop.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    cop.handle({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'generate_image', kind: 'other', status: 'in_progress' });
    cop.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64_2, mimeType: 'image/png' } }],
    });
    expect(copEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 'c1' },
    ]);

    // Muse: message chunk + image-only tool completion.
    const museEvents: AgentEvent[] = [];
    const muse = createMuseUpdateHandler((e) => museEvents.push(e));
    muse.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    muse.handle({ sessionUpdate: 'tool_call', toolCallId: 'm1', title: 'generate_image', kind: 'other', status: 'in_progress' });
    muse.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'm1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64_2, mimeType: 'image/png' } }],
    });
    expect(museEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 'm1' },
    ]);
  });

  it('Generic ACP (OpenCode, Goose, Cline, OpenHands, Custom ACP) & Pi: emit images and preserve them through filters', () => {
    // Shared ACP handler (OpenCode, Goose, Custom ACP).
    const acpEvents: AgentEvent[] = [];
    const acp = createAcpUpdateHandler((e) => acpEvents.push(e));
    acp.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    acp.handle({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'image_gen', kind: 'other', status: 'in_progress' });
    acp.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64_2, mimeType: 'image/png' } }],
    });
    // Goose read_image (kind: read) is skipped.
    acp.handle({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'read_image', kind: 'read', status: 'in_progress' });
    acp.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't2',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } }],
    });
    expect(acpEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 't1' },
    ]);

    // Cline filter preserves MCP image content blocks through clineUpdate().
    const clineEvents: AgentEvent[] = [];
    const clineAcp = createAcpUpdateHandler((e) => clineEvents.push(e));
    clineAcp.handle(
      clineUpdate({ sessionUpdate: 'tool_call', toolCallId: 'cl1', title: 'imagen:generate', kind: 'other', status: 'in_progress' }),
    );
    clineAcp.handle(
      clineUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cl1',
        status: 'completed',
        rawOutput: {
          content: [
            { type: 'text', text: 'Created' },
            { type: 'image', data: PNG_B64, mimeType: 'image/png' },
          ],
        },
      }),
    );
    expect(clineEvents.filter((e) => e.type === 'image')).toEqual([{ type: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'cl1' }]);

    // OpenHands filter preserves observation image content blocks through openhandsToolResult().
    const ohEvents: AgentEvent[] = [];
    const ohAcp = createAcpUpdateHandler((e) => ohEvents.push(e));
    ohAcp.handle({ sessionUpdate: 'tool_call', toolCallId: 'oh1', title: 'imagen_generate', kind: 'other', status: 'in_progress' });
    ohAcp.handle(
      openhandsToolResult({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'oh1',
        status: 'completed',
        rawOutput: {
          observation: {
            content: [
              { type: 'text', text: 'ok' },
              { type: 'image', data: PNG_B64, mimeType: 'image/png' },
            ],
          },
        },
      }),
    );
    expect(ohEvents.filter((e) => e.type === 'image')).toEqual([{ type: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'oh1' }]);

    // Pi RPC handler: assistant message images + non-read tool images (skipping built-in `read`).
    const piEvents: AgentEvent[] = [];
    const pi = createPiEventHandler((e) => piEvents.push(e));
    pi.handle({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'mcp__imagen__generate', args: {} });
    pi.handle({
      type: 'tool_execution_end',
      toolCallId: 'p1',
      isError: false,
      result: { content: [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }] },
    });
    pi.handle({ type: 'tool_execution_start', toolCallId: 'p2', toolName: 'read', args: { path: 'a.png' } });
    pi.handle({
      type: 'tool_execution_end',
      toolCallId: 'p2',
      isError: false,
      result: { content: [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }] },
    });
    pi.handle({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'image', data: PNG_B64_2, mimeType: 'image/png' }] },
    });
    expect(piEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'p1' },
      { type: 'image', data: PNG_B64_2, mimeType: 'image/png' },
    ]);
  });

  it('handles Goose spaced prefixes, path-bearing ACP titles, acpTurn hooks.toolKind, OpenHands rawOutput, and Codex inputImage/incomplete', () => {
    // Goose spaced extension prefixes & path-bearing ACP titles.
    expect(isReadOnlyImageTool('developer: read_image')).toBe(true);
    expect(isReadOnlyImageTool('Read src/logo.png')).toBe(true);
    expect(isReadOnlyImageTool('Read: src/logo.png')).toBe(true);
    expect(isReadOnlyImageTool('Read: logo.png')).toBe(true);
    expect(shouldEmitToolImages('developer: read_image')).toBe(false);
    expect(shouldEmitToolImages('Read src/logo.png')).toBe(false);
    expect(isGatewayToolName('harness-relay: browser_screenshot')).toBe(true);
    expect(isGatewayToolName('browser_screenshot http://localhost:3000/index.html')).toBe(true);
    expect(shouldEmitToolImages('browser_screenshot http://localhost:3000/index.html')).toBe(false);
    expect(isImageGenerationToolName('imagen: generate_image')).toBe(true);
    expect(shouldEmitToolImages('imagen: generate_image')).toBe(true);

    // acpTurn respects hooks.toolKind (Goose sends raw kind: 'other' for every tool) and in_progress content fallback.
    const gooseEvents: AgentEvent[] = [];
    const gooseAcp = createAcpUpdateHandler((e) => gooseEvents.push(e), {
      toolKind: (u) => (String(u.title ?? '').includes('inspect_asset') ? 'read' : 'other'),
    });
    gooseAcp.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'g1',
      title: 'developer: inspect_asset',
      kind: 'other',
      status: 'in_progress',
    });
    gooseAcp.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'g1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } }],
    });
    // Non-read tool streaming content during in_progress and omitting content on final completed update.
    gooseAcp.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'g2',
      title: 'imagen: generate_image',
      kind: 'other',
      status: 'in_progress',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64_2, mimeType: 'image/png' } }],
    });
    gooseAcp.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'g2', status: 'completed' });
    expect(gooseEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 'g2' },
    ]);

    // OpenHands: rawOutput.content without observation wrapper, plus savedPath metadata preserved.
    const ohEvents: AgentEvent[] = [];
    const ohAcp = createAcpUpdateHandler((e) => ohEvents.push(e));
    ohAcp.handle({ sessionUpdate: 'tool_call', toolCallId: 'oh2', title: 'mcp__img__paint', kind: 'other', status: 'in_progress' });
    ohAcp.handle(
      openhandsToolResult({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'oh2',
        status: 'completed',
        rawOutput: { content: [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }] },
      }),
    );
    ohAcp.handle({ sessionUpdate: 'tool_call', toolCallId: 'oh3', title: 'generate_image', kind: 'other', status: 'in_progress' });
    ohAcp.handle(
      openhandsToolResult({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'oh3',
        status: 'completed',
        rawOutput: { observation: { text: 'done', savedPath: '/work/generated.png' } },
      }),
    );
    expect(ohEvents.filter((e) => e.type === 'image')).toEqual([
      { type: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'oh2' },
      { type: 'image', path: '/work/generated.png', toolId: 'oh3' },
    ]);

    // Codex: dynamicToolCall inputImage data URL (remote URL rejected) and imageGeneration status: 'incomplete' is ok: false.
    const codexEvents: AgentEvent[] = [];
    const codex = createCodexUpdateHandler((e) => codexEvents.push(e));
    codex.handle('item/started', { item: { type: 'imageGeneration', id: 'ig-inc', prompt: 'castle' } });
    codex.handle('item/completed', { item: { type: 'imageGeneration', id: 'ig-inc', status: 'incomplete', result: PNG_B64 } });
    codex.handle('item/started', { item: { type: 'dynamicToolCall', id: 'dt1', tool: 'render_diagram' } });
    codex.handle('item/completed', {
      item: {
        type: 'dynamicToolCall',
        id: 'dt1',
        tool: 'render_diagram',
        status: 'completed',
        contentItems: [
          { type: 'inputImage', imageUrl: `data:image/png;charset=utf-8;base64,${PNG_B64}` },
          { type: 'inputImage', imageUrl: 'https://evil.example/tracker.png' },
        ],
      },
    });
    const incEnd = codexEvents.find((e) => e.type === 'tool_end' && e.id === 'ig-inc');
    expect(incEnd).toMatchObject({ type: 'tool_end', id: 'ig-inc', ok: false });
    expect(codexEvents.filter((e) => e.type === 'image')).toEqual([{ type: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'dt1' }]);
  });

  it('rejects HEIC, withheld DB files, directories, and oversized data strings; supports RFC 2397 data URLs, file:// URIs, ~~~ fences, and double-backtick inline code', () => {
    // AVIF vs HEIC (mif1 without avif/avis compatible brand must be rejected).
    const heic = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65,
      0x69, 0x63,
    ]);
    const avifCompat = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x69, 0x66, 0x31, 0x61, 0x76,
      0x69, 0x66,
    ]);
    expect(sniffRasterImage(heic)).toBeUndefined();
    expect(sniffRasterImage(avifCompat)).toEqual({ mimeType: 'image/avif', ext: 'avif' });

    // RFC 2397 data URL with charset param + O(1) early rejection of oversized whitespace-padded base64.
    const rfc = decodeInlineGeneratedImage(`data:image/png;charset=utf-8;base64,${PNG_B64}`);
    expect(rfc?.mimeType).toBe('image/png');
    expect(decodeInlineGeneratedImage(' '.repeat(1000) + PNG_B64, 'image/png', 64)).toBeUndefined();
    expect(decodeInlineGeneratedImage(PNG_B64 + ' '.repeat(1000), 'image/png', 64)).toBeUndefined();

    // Withheld server file (registered DB), directory named dir.png, and file:// URI support.
    const tmp = mkdtempSync(join(tmpdir(), 'relay-genimg-sec-'));
    try {
      const rootDir = join(tmp, 'work');
      const codexGen = join(tmp, 'codex-gen');
      mkdirSync(rootDir, { recursive: true });
      mkdirSync(codexGen, { recursive: true });

      const dbPath = join(rootDir, 'relay.db');
      const db = openDatabase(dbPath);
      try {
        // Even if someone links/renames or references a withheld DB inode inside an allowed root, refuse it.
        const dbAlias = join(rootDir, 'db-copy.png');
        if (process.platform !== 'win32') {
          symlinkSync(dbPath, dbAlias);
          expect(resolveGeneratedImageFile(dbAlias, [rootDir])).toBeUndefined();
        }
      } finally {
        db.close();
      }

      // Directory named dir.png is refused (not a regular file).
      const dirPng = join(rootDir, 'dir.png');
      mkdirSync(dirPng);
      expect(resolveGeneratedImageFile(dirPng, [rootDir])).toBeUndefined();

      // file:// URI pointing to an allowed image resolves cleanly, and Markdown with <path with spaces>, ~~~ fences,
      // and double-backtick inline code spans behaves correctly.
      const spacedFile = join(codexGen, 'my image.png');
      writeFileSync(spacedFile, PNG_BYTES);
      const fromUrl = resolveGeneratedImageFile(pathToFileURL(spacedFile).href, [codexGen]);
      expect(fromUrl?.mimeType).toBe('image/png');

      const outDir = join(tmp, 'attachments');
      const saved = persistGeneratedImage(
        { path: pathToFileURL(spacedFile).href, alt: 'Spaced' },
        { dir: outDir, allowedPathRoots: [codexGen], alreadySavedCount: 0 },
      )!;
      expect(saved).toBeDefined();
      const msg: Pick<ChatMessage, 'parts'> = {
        parts: [
          {
            type: 'text',
            text: [
              `Example: \`\`code with \` tick ![keep](<${spacedFile}>)\`\` and real ![show](<${spacedFile}>)`,
              '~~~md',
              `![in-tilde](<${spacedFile}>)`,
              '~~~',
            ].join('\n'),
          },
        ],
      };
      expect(finalizeGeneratedImages(msg, [saved], [rootDir])).toBe(true);
      const out = (msg.parts[0] as { type: 'text'; text: string }).text;
      expect(out).toContain(`\`\`code with \` tick ![keep](<${spacedFile}>)\`\``);
      expect(out).toContain(`and real ![show](${saved.filename})`);
      expect(out).toContain(`![in-tilde](<${spacedFile}>)`);
      // Rewritten in-place, so not appended a second time.
      expect(out.split(saved.filename).length - 1).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
