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
  extractContentMedia,
  extractToolMedia,
  isGatewayToolName,
  isMediaGenerationToolName,
  isReadOnlyMediaTool,
  shouldEmitToolMedia,
} from '../src/server/agents/media';
import { createMuseUpdateHandler } from '../src/server/agents/muse';
import { openhandsToolResult } from '../src/server/agents/openhands';
import { createPiEventHandler } from '../src/server/agents/pi';
import type { AgentEvent } from '../src/server/agents/types';
import { copyShownFiles, attachmentsDir } from '../src/server/attachments';
import { openDatabase } from '../src/server/db';
import {
  GENERATED_MEDIA_LIMITS,
  allowedGeneratedMediaRoots,
  decodeInlineGeneratedMedia,
  finalizeGeneratedMedia,
  formatGeneratedMediaMarkdown,
  maxBytesForMediaKind,
  persistGeneratedMedia,
  resolveGeneratedMediaFile,
  sniffGeneratedMedia,
} from '../src/server/generatedMedia';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const PNG_B64 = PNG_BYTES.toString('base64');
const PNG_BYTES_2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x53]);
const PNG_B64_2 = PNG_BYTES_2.toString('base64');
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF89_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const WEBP_BYTES = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'binary');
const AVIF_BYTES = Buffer.from('\x00\x00\x00\x1cftypavif\x00\x00\x00\x00', 'binary');

// Minimal valid audio & video magic-byte fixtures.
const WAV_BYTES = Buffer.from(
  'RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00',
  'binary',
);
const WAV_B64 = WAV_BYTES.toString('base64');
const MP3_ID3_BYTES = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00]);
const MP3_RAW_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
const AAC_ADTS_BYTES = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f, 0xfc, 0x00]);
const OGG_OPUS_BYTES = Buffer.from(
  'OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x08OpusHead',
  'binary',
);
const OGG_THEORA_BYTES = Buffer.from(
  'OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x08\x80theora',
  'binary',
);
const FLAC_BYTES = Buffer.from('fLaC\x00\x00\x00\x22\x10\x00\x10\x00', 'binary');
const M4A_BYTES = Buffer.from('\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A isom', 'binary');
const MP4_BYTES = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41', 'binary');
const MP4_B64 = MP4_BYTES.toString('base64');
const MOV_BYTES = Buffer.from('\x00\x00\x00\x14ftypqt  \x00\x00\x02\x00qt  ', 'binary');
const WEBM_BYTES = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81, 0x04, 0x42, 0xf3, 0x81, 0x08, 0x42, 0x82,
  0x84, 0x77, 0x65, 0x62, 0x6d,
]);

describe('generated media security & persistence (generatedMedia.ts)', () => {
  it('sniffs all supported image, audio, and video formats and rejects SVG, HTML, HEIC, UTF-16LE BOM, and Ogg Theora', () => {
    // Raster images
    expect(sniffGeneratedMedia(PNG_BYTES)).toEqual({ kind: 'image', mimeType: 'image/png', ext: 'png' });
    expect(sniffGeneratedMedia(JPEG_BYTES)).toEqual({ kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' });
    expect(sniffGeneratedMedia(GIF89_BYTES)).toEqual({ kind: 'image', mimeType: 'image/gif', ext: 'gif' });
    expect(sniffGeneratedMedia(WEBP_BYTES)).toEqual({ kind: 'image', mimeType: 'image/webp', ext: 'webp' });
    expect(sniffGeneratedMedia(AVIF_BYTES)).toEqual({ kind: 'image', mimeType: 'image/avif', ext: 'avif' });

    // Audio
    expect(sniffGeneratedMedia(WAV_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/wav', ext: 'wav' });
    expect(sniffGeneratedMedia(MP3_ID3_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/mpeg', ext: 'mp3' });
    expect(sniffGeneratedMedia(MP3_RAW_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/mpeg', ext: 'mp3' });
    expect(sniffGeneratedMedia(AAC_ADTS_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/aac', ext: 'aac' });
    expect(sniffGeneratedMedia(OGG_OPUS_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/ogg', ext: 'ogg' });
    expect(sniffGeneratedMedia(FLAC_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/flac', ext: 'flac' });
    expect(sniffGeneratedMedia(M4A_BYTES)).toEqual({ kind: 'audio', mimeType: 'audio/mp4', ext: 'm4a' });
    expect(sniffGeneratedMedia(MP4_BYTES, 'audio')).toEqual({ kind: 'audio', mimeType: 'audio/mp4', ext: 'm4a' });
    expect(sniffGeneratedMedia(WEBM_BYTES, 'audio')).toEqual({ kind: 'audio', mimeType: 'audio/webm', ext: 'weba' });

    // Video
    expect(sniffGeneratedMedia(MP4_BYTES)).toEqual({ kind: 'video', mimeType: 'video/mp4', ext: 'mp4' });
    expect(sniffGeneratedMedia(MOV_BYTES)).toEqual({ kind: 'video', mimeType: 'video/quicktime', ext: 'mov' });
    expect(sniffGeneratedMedia(WEBM_BYTES)).toEqual({ kind: 'video', mimeType: 'video/webm', ext: 'webm' });

    // Rejected payloads
    expect(sniffGeneratedMedia(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeUndefined();
    expect(sniffGeneratedMedia(Buffer.from('<html><script>alert(1)</script></html>'))).toBeUndefined();
    expect(sniffGeneratedMedia(Buffer.from([0x89, 0x50]))).toBeUndefined();
    // UTF-16LE BOM (`FF FE`) must never be misclassified as raw MP3 sync!
    expect(sniffGeneratedMedia(Buffer.from([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]))).toBeUndefined();
    // Ogg Theora (video inside Ogg) is not an allowlisted audio or video format.
    expect(sniffGeneratedMedia(OGG_THEORA_BYTES)).toBeUndefined();
    // Invalid ID3 synchsafe size byte (high bit set) is rejected.
    expect(sniffGeneratedMedia(Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00]))).toBeUndefined();
    // MP3 free/invalid bitrate nibble (0x00 or 0xF0) is rejected.
    expect(sniffGeneratedMedia(Buffer.from([0xff, 0xfb, 0x00, 0x00]))).toBeUndefined();
    expect(sniffGeneratedMedia(Buffer.from([0xff, 0xfb, 0xf0, 0x00]))).toBeUndefined();
  });

  it('decodes valid inline image, audio, and video base64/data URLs and rejects SVG, kind mismatches, remote URLs, and oversized payloads', () => {
    expect(decodeInlineGeneratedMedia(PNG_B64, { declaredMime: 'image/png' })?.ext).toBe('png');
    expect(decodeInlineGeneratedMedia(`data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`)?.ext).toBe('jpg');
    expect(decodeInlineGeneratedMedia(JPEG_BYTES.toString('base64'), { declaredMime: 'image/jpg' })?.ext).toBe('jpg');
    expect(decodeInlineGeneratedMedia(WAV_B64, { declaredMime: 'audio/wav', expectedKind: 'audio' })).toMatchObject({
      kind: 'audio',
      ext: 'wav',
      mimeType: 'audio/wav',
    });
    expect(decodeInlineGeneratedMedia(`data:audio/mpeg;base64,${MP3_ID3_BYTES.toString('base64')}`)).toMatchObject({
      kind: 'audio',
      ext: 'mp3',
    });
    expect(decodeInlineGeneratedMedia(MP4_B64, { declaredMime: 'video/mp4', expectedKind: 'video' })).toMatchObject({
      kind: 'video',
      ext: 'mp4',
      mimeType: 'video/mp4',
    });
    expect(decodeInlineGeneratedMedia(MP4_B64, { declaredMime: 'audio/mp4', expectedKind: 'audio' })).toMatchObject({
      kind: 'audio',
      ext: 'm4a',
      mimeType: 'audio/mp4',
    });
    expect(decodeInlineGeneratedMedia(WEBM_BYTES.toString('base64'), { declaredMime: 'audio/webm', expectedKind: 'audio' })).toMatchObject({
      kind: 'audio',
      ext: 'weba',
    });

    // Per-kind size caps (20 MiB images, 50 MiB audio/video).
    expect(maxBytesForMediaKind('image')).toBe(20 * 1024 * 1024);
    expect(maxBytesForMediaKind('audio')).toBe(50 * 1024 * 1024);
    expect(maxBytesForMediaKind('video')).toBe(50 * 1024 * 1024);

    // Rejects kind mismatch (e.g., declared image/png with WAV bytes, or declared video with PNG bytes).
    expect(decodeInlineGeneratedMedia(WAV_B64, { declaredMime: 'image/png', expectedKind: 'image' })).toBeUndefined();
    expect(decodeInlineGeneratedMedia(PNG_B64, { declaredMime: 'video/mp4', expectedKind: 'video' })).toBeUndefined();
    expect(decodeInlineGeneratedMedia(MP4_B64, { declaredMime: 'image/png' })).toBeUndefined();
    expect(decodeInlineGeneratedMedia(PNG_B64, { expectedKind: 'audio' })).toBeUndefined();
    // Rejects SVG even when wrapped in a data URL or declared with PNG bytes.
    expect(decodeInlineGeneratedMedia(`data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`)).toBeUndefined();
    expect(decodeInlineGeneratedMedia(PNG_B64, { declaredMime: 'image/svg+xml' })).toBeUndefined();
    // Rejects remote URLs.
    expect(decodeInlineGeneratedMedia('https://evil.example/a.png', { declaredMime: 'image/png' })).toBeUndefined();
    expect(decodeInlineGeneratedMedia('https://evil.example/a.mp3', { declaredMime: 'audio/mpeg' })).toBeUndefined();
    // Rejects non-media bytes with media MIME.
    expect(decodeInlineGeneratedMedia(Buffer.from('hello world').toString('base64'), { declaredMime: 'image/png' })).toBeUndefined();
    expect(decodeInlineGeneratedMedia(Buffer.from('hello world').toString('base64'), { declaredMime: 'audio/wav' })).toBeUndefined();
    // Rejects malformed base64.
    expect(decodeInlineGeneratedMedia('not!valid!base64', { declaredMime: 'image/png' })).toBeUndefined();
    // Enforces size limit.
    expect(decodeInlineGeneratedMedia(PNG_B64, { declaredMime: 'image/png', expectedKind: 'image', maxBytes: 8 })).toBeUndefined();
    expect(decodeInlineGeneratedMedia(WAV_B64, { declaredMime: 'audio/wav', expectedKind: 'audio', maxBytes: 8 })).toBeUndefined();
  });

  it('computes strictly scoped allowedGeneratedMediaRoots per provider', () => {
    const codexRoots = allowedGeneratedMediaRoots({
      provider: 'codex',
      cwd: '/repo',
      addDirs: ['/extra'],
      env: { CODEX_HOME: '/custom/codex-home' },
      home: '/home/u',
    });
    expect(codexRoots).toEqual(['/repo', '/extra', join('/custom/codex-home', 'generated_images')]);

    const agyRoots = allowedGeneratedMediaRoots({
      provider: 'antigravity',
      cwd: '/repo',
      env: {},
      sessionId: 'conv-123',
      home: '/home/u',
    });
    expect(agyRoots).toEqual(['/repo', join('/home/u', '.gemini', 'antigravity', 'brain', 'conv-123')]);

    // Unsafe sessionId with traversal must never be added.
    const unsafeAgy = allowedGeneratedMediaRoots({
      provider: 'antigravity',
      cwd: '/repo',
      env: {},
      sessionId: '../other',
      home: '/home/u',
    });
    expect(unsafeAgy).toEqual(['/repo']);

    // Other providers get workspace roots only.
    expect(allowedGeneratedMediaRoots({ provider: 'claude', cwd: '/repo', home: '/home/u' })).toEqual(['/repo']);
  });

  it('validates file-backed generated media with root containment, symlink checks, .git exclusion, kind match, and caps', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'relay-genmedia-'));
    try {
      const codexGen = join(tmp, '.codex', 'generated_images');
      const outside = join(tmp, 'outside');
      const gitDir = join(codexGen, '.git');
      const outDir = join(tmp, 'attachments');
      mkdirSync(codexGen, { recursive: true });
      mkdirSync(outside, { recursive: true });
      mkdirSync(gitDir, { recursive: true });

      const good = join(codexGen, 'img_1.png');
      const goodWav = join(codexGen, 'voice.wav');
      const goodMp4 = join(codexGen, 'clip.mp4');
      const mismatchFile = join(codexGen, 'trick.png');
      const secret = join(outside, 'secret.png');
      const inGit = join(gitDir, 'git.png');
      const badMagic = join(codexGen, 'spoof.png');
      writeFileSync(good, PNG_BYTES);
      writeFileSync(goodWav, WAV_BYTES);
      writeFileSync(goodMp4, MP4_BYTES);
      writeFileSync(mismatchFile, WAV_BYTES); // .png extension but WAV audio bytes -> must be rejected
      writeFileSync(secret, PNG_BYTES);
      writeFileSync(inGit, PNG_BYTES);
      writeFileSync(badMagic, Buffer.from('<svg></svg>'));

      // Valid files inside allowed root (including tilde expansion).
      const resolved = resolveGeneratedMediaFile('~/.codex/generated_images/img_1.png', [codexGen], { home: tmp });
      expect(resolved?.ext).toBe('png');
      expect(resolved?.kind).toBe('image');
      expect(resolved?.bytes.equals(PNG_BYTES)).toBe(true);

      const resolvedWav = resolveGeneratedMediaFile(goodWav, [codexGen], { expectedKind: 'audio', home: tmp });
      expect(resolvedWav).toMatchObject({ kind: 'audio', ext: 'wav', mimeType: 'audio/wav' });

      const resolvedMp4 = resolveGeneratedMediaFile(goodMp4, [codexGen], { expectedKind: 'video', home: tmp });
      expect(resolvedMp4).toMatchObject({ kind: 'video', ext: 'mp4', mimeType: 'video/mp4' });

      // Extension/declared kind mismatch is refused.
      expect(resolveGeneratedMediaFile(mismatchFile, [codexGen], { home: tmp })).toBeUndefined();
      expect(resolveGeneratedMediaFile(goodWav, [codexGen], { expectedKind: 'image', home: tmp })).toBeUndefined();

      // Outside root, .git, NUL byte, UNC path, bad magic are all refused.
      expect(resolveGeneratedMediaFile(secret, [codexGen], { home: tmp })).toBeUndefined();
      expect(resolveGeneratedMediaFile(inGit, [codexGen], { home: tmp })).toBeUndefined();
      expect(resolveGeneratedMediaFile(`${good}\0.png`, [codexGen], { home: tmp })).toBeUndefined();
      expect(resolveGeneratedMediaFile('\\\\host\\share\\a.png', [codexGen], { home: tmp })).toBeUndefined();
      expect(resolveGeneratedMediaFile(badMagic, [codexGen], { home: tmp })).toBeUndefined();

      if (process.platform !== 'win32') {
        const escapeLink = join(codexGen, 'escape.png');
        symlinkSync(secret, escapeLink);
        expect(resolveGeneratedMediaFile(escapeLink, [codexGen], { home: tmp })).toBeUndefined();
      }

      // Persisting writes owner-only file with server-generated filename.
      const saved = persistGeneratedMedia(
        { path: good, alt: 'A watercolor [cat]\nwith brackets' },
        { dir: outDir, allowedPathRoots: [codexGen], alreadySavedCount: 0, home: tmp },
      );
      expect(saved?.filename).toMatch(/^generated-[a-f0-9]{16}\.png$/);
      expect(existsSync(join(outDir, saved!.filename))).toBe(true);
      if (process.platform !== 'win32') {
        expect(statSync(join(outDir, saved!.filename)).mode & 0o777).toBe(0o600);
      }

      const savedWav = persistGeneratedMedia(
        { path: goodWav, kind: 'audio', alt: 'Voiceover' },
        { dir: outDir, allowedPathRoots: [codexGen], alreadySavedCount: 1, home: tmp },
      );
      expect(savedWav?.filename).toMatch(/^generated-[a-f0-9]{16}\.wav$/);
      expect(savedWav?.kind).toBe('audio');

      // Per-turn count cap enforced.
      expect(
        persistGeneratedMedia(
          { data: PNG_B64, mimeType: 'image/png', kind: 'image' },
          { dir: outDir, allowedPathRoots: [codexGen], alreadySavedCount: GENERATED_MEDIA_LIMITS.maxPerTurn },
        ),
      ).toBeUndefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('sanitizes alt text by media kind and reconciles, rewrites external savedPaths (images & audio links), and deduplicates reply Markdown', () => {
    expect(formatGeneratedMediaMarkdown('generated-0123456789abcdef.png', 'image', 'A [cat]\nwith \\slashes')).toBe(
      '![A cat with slashes](generated-0123456789abcdef.png)',
    );
    expect(formatGeneratedMediaMarkdown('generated-0123456789abcdef.png', 'image', '   ')).toBe(
      '![Generated image](generated-0123456789abcdef.png)',
    );
    expect(formatGeneratedMediaMarkdown('generated-0123456789abcdef.wav', 'audio', '   ')).toBe(
      '![Generated audio](generated-0123456789abcdef.wav)',
    );
    expect(formatGeneratedMediaMarkdown('generated-0123456789abcdef.mp4', 'video', '   ')).toBe(
      '![Generated video](generated-0123456789abcdef.mp4)',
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
      const extWav = join(codexGen, 'narration.wav');
      writeFileSync(wsPng, PNG_BYTES);
      writeFileSync(extPng, PNG_BYTES_2);
      writeFileSync(extWav, WAV_BYTES);

      const saved1 = persistGeneratedMedia(
        { data: PNG_B64, path: wsPng, kind: 'image', alt: 'Workspace cat' },
        { dir: att, allowedPathRoots: [cwd, codexGen], alreadySavedCount: 0, home: tmp },
      )!;
      const saved2 = persistGeneratedMedia(
        { path: extPng, kind: 'image', alt: 'External cat' },
        { dir: att, allowedPathRoots: [cwd, codexGen], alreadySavedCount: 1, home: tmp },
      )!;
      const savedAudio = persistGeneratedMedia(
        { path: extWav, kind: 'audio', alt: 'Narration' },
        { dir: att, allowedPathRoots: [cwd, codexGen], alreadySavedCount: 2, home: tmp },
      )!;

      // Case 1: Agent embeds workspace image + external image + external audio link; fenced code untouched.
      const msg: Pick<ChatMessage, 'parts'> = {
        parts: [
          {
            type: 'text',
            text: [
              'Workspace copy: ![ws](out/existing.png)',
              'External path: ![ext](~/.codex/generated_images/cat.png)',
              'Audio link: [Listen](~/.codex/generated_images/narration.wav)',
              '```md',
              '![code](~/.codex/generated_images/cat.png)',
              '```',
            ].join('\n'),
          },
        ],
      };
      const changed = finalizeGeneratedMedia(msg, [saved1, saved2, savedAudio], [cwd, att], tmp);
      expect(changed).toBe(true);
      const text = (msg.parts[0] as { type: 'text'; text: string }).text;
      // External paths rewritten in-place to persisted generated filenames.
      expect(text).toContain(`![ext](${saved2.filename})`);
      expect(text).toContain(`[Listen](${savedAudio.filename})`);
      // Fenced code block NOT rewritten.
      expect(text).toContain('![code](~/.codex/generated_images/cat.png)');
      // Neither saved1 (already shown via out/existing.png) nor saved2/savedAudio (rewritten) is duplicated.
      expect(text).not.toContain(saved1.filename);
      expect(text.split(saved2.filename)).toHaveLength(2);
      expect(text.split(savedAudio.filename)).toHaveLength(2);

      // Case 2: Media-only turn (no text part at all) creates a text part with the media.
      const audioOnly: Pick<ChatMessage, 'parts'> = { parts: [{ type: 'tool', id: 'ag-1', name: 'generate_audio', status: 'done' }] };
      expect(finalizeGeneratedMedia(audioOnly, [savedAudio], [cwd, att], tmp)).toBe(true);
      expect(audioOnly.parts).toHaveLength(2);
      expect(audioOnly.parts[1]).toEqual({ type: 'text', text: `![Narration](${savedAudio.filename})` });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('copies persisted generated images, audio, and video when branching a conversation via copyShownFiles', async () => {
    const fromId = `gen-from-${Date.now()}`;
    const toId = `gen-to-${Date.now()}`;
    const fromDir = attachmentsDir(fromId);
    const toDir = attachmentsDir(toId);
    try {
      mkdirSync(fromDir, { recursive: true });
      const imgFile = 'generated-abcdef0123456789.png';
      const audFile = 'generated-0123456789abcdef.wav';
      const vidFile = 'generated-fedcba9876543210.mp4';
      writeFileSync(join(fromDir, imgFile), PNG_BYTES);
      writeFileSync(join(fromDir, audFile), WAV_BYTES);
      writeFileSync(join(fromDir, vidFile), MP4_BYTES);
      const messages: ChatMessage[] = [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          parts: [
            {
              type: 'text',
              text: `Here they are:\n\n![Cat](${imgFile})\n\n![Voice](${audFile})\n\n![Clip](${vidFile})`,
            },
          ],
          createdAt: Date.now(),
          status: 'done',
        },
      ];
      await copyShownFiles(fromId, toId, messages);
      expect(readFileSync(join(toDir, imgFile)).equals(PNG_BYTES)).toBe(true);
      expect(readFileSync(join(toDir, audFile)).equals(WAV_BYTES)).toBe(true);
      expect(readFileSync(join(toDir, vidFile)).equals(MP4_BYTES)).toBe(true);
    } finally {
      rmSync(fromDir, { recursive: true, force: true });
      rmSync(toDir, { recursive: true, force: true });
    }
  });
});

describe('tool filter & content media extraction (agents/media.ts)', () => {
  it('filters out read/inspection tools and Harness Relay gateway tools while allowing image, audio, and video generators', () => {
    expect(isReadOnlyMediaTool('Read')).toBe(true);
    expect(isReadOnlyMediaTool('read_image')).toBe(true);
    expect(isReadOnlyMediaTool('read_audio')).toBe(true);
    expect(isReadOnlyMediaTool('read_video')).toBe(true);
    expect(isReadOnlyMediaTool('inspect_media')).toBe(true);
    expect(isReadOnlyMediaTool('view_image')).toBe(true);
    expect(isReadOnlyMediaTool('view_file', 'read')).toBe(true);
    expect(isReadOnlyMediaTool('mcp__fs__read_file')).toBe(true);
    expect(isReadOnlyMediaTool('generate_image', 'other')).toBe(false);
    expect(isReadOnlyMediaTool('generate_audio', 'other')).toBe(false);
    expect(isReadOnlyMediaTool('generate_video', 'other')).toBe(false);

    expect(isGatewayToolName('harness-relay:browser_screenshot')).toBe(true);
    expect(isGatewayToolName('mcp__harness-relay__computer_screenshot')).toBe(true);
    expect(isGatewayToolName('preview_observe')).toBe(true);
    expect(isGatewayToolName('preview_verify')).toBe(true);
    expect(isGatewayToolName('meeting_transcript')).toBe(true);
    expect(isGatewayToolName('mcp__imagegen__generate_image')).toBe(false);
    expect(isGatewayToolName('mcp__tts__text_to_speech')).toBe(false);
    expect(isGatewayToolName('mcp__veo__generate_video')).toBe(false);

    expect(isMediaGenerationToolName('generate_image')).toBe(true);
    expect(isMediaGenerationToolName('mcp__nano__create_image')).toBe(true);
    expect(isMediaGenerationToolName('image_gen')).toBe(true);
    expect(isMediaGenerationToolName('generate_audio')).toBe(true);
    expect(isMediaGenerationToolName('text_to_speech')).toBe(true);
    expect(isMediaGenerationToolName('synthesize_speech')).toBe(true);
    expect(isMediaGenerationToolName('generate_music')).toBe(true);
    expect(isMediaGenerationToolName('generate_video')).toBe(true);
    expect(isMediaGenerationToolName('text_to_video')).toBe(true);
    expect(isMediaGenerationToolName('render_video')).toBe(true);
    expect(isMediaGenerationToolName('shell')).toBe(false);

    expect(shouldEmitToolMedia('Read')).toBe(false);
    expect(shouldEmitToolMedia('harness-relay:browser_screenshot')).toBe(false);
    expect(shouldEmitToolMedia('mcp__dalle__generate_image')).toBe(true);
    expect(shouldEmitToolMedia('mcp__elevenlabs__text_to_speech')).toBe(true);
    expect(shouldEmitToolMedia('mcp__veo__generate_video')).toBe(true);
  });

  it('extracts image, audio, and video from ACP, MCP, Anthropic, resource blobs, and file data URLs while ignoring SVG and remote URLs', () => {
    const items = extractContentMedia([
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      {
        type: 'content',
        content: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: JPEG_BYTES.toString('base64') } },
      },
      { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
      { type: 'resource', resource: { blob: WEBP_BYTES.toString('base64'), mimeType: 'image/webp' } },
      { type: 'resource', resource: { blob: MP4_B64, mimeType: 'video/mp4', uri: 'file:///tmp/out/scene.mp4' } },
      { type: 'file', url: `data:image/gif;base64,${GIF89_BYTES.toString('base64')}`, filename: 'anim.gif' },
      { type: 'file', url: `data:audio/mpeg;base64,${MP3_ID3_BYTES.toString('base64')}`, filename: 'voice.mp3' },
      { type: 'file', url: `data:video/webm;base64,${WEBM_BYTES.toString('base64')}`, filename: 'demo.webm' },
      // Ignored: SVG and remote URLs.
      { type: 'image', data: Buffer.from('<svg></svg>').toString('base64'), mimeType: 'image/svg+xml' },
      { type: 'image', data: 'https://example.com/remote.png', mimeType: 'image/png' },
      { type: 'audio', data: 'https://example.com/remote.mp3', mimeType: 'audio/mpeg' },
      { type: 'video', data: 'https://example.com/remote.mp4', mimeType: 'video/mp4' },
    ]);
    expect(items).toHaveLength(8);
    expect(items.map((i) => [i.kind, i.mimeType])).toEqual([
      ['image', 'image/png'],
      ['image', 'image/jpeg'],
      ['audio', 'audio/wav'],
      ['image', 'image/webp'],
      ['video', 'video/mp4'],
      ['image', 'image/gif'],
      ['audio', 'audio/mpeg'],
      ['video', 'video/webm'],
    ]);
    expect(items[4]?.alt).toBe('scene.mp4');
    expect(items[5]?.alt).toBe('anim.gif');
    expect(items[6]?.alt).toBe('voice.mp3');
    expect(items[7]?.alt).toBe('demo.webm');

    // Explicit media-generation tools extract saved paths from rawOutput with inferred kind.
    expect(extractToolMedia({ name: 'generate_image', rawOutput: { savedPath: '/tmp/out.png' } })).toEqual([
      { kind: 'image', path: '/tmp/out.png' },
    ]);
    expect(extractToolMedia({ name: 'text_to_speech', rawOutput: { audio_path: '/tmp/voice.wav' } })).toEqual([
      { kind: 'audio', path: '/tmp/voice.wav' },
    ]);
    expect(extractToolMedia({ name: 'generate_video', rawOutput: { videoPath: '/tmp/clip.mp4' } })).toEqual([
      { kind: 'video', path: '/tmp/clip.mp4' },
    ]);
    // Non-media-generation tool does NOT grab arbitrary `rawOutput.path`.
    expect(extractToolMedia({ name: 'write_file', rawOutput: { path: '/tmp/out.png' } })).toEqual([]);
    expect(extractToolMedia({ name: 'write_file', rawOutput: { path: '/tmp/out.mp4' } })).toEqual([]);
  });
});

describe('all coding agent adapters emit normalized outbound media events (image, audio, video)', () => {
  it('Codex: handles imageGeneration (inline base64, fileId+savedPath, failure) and MCP image/audio/video tools', () => {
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
    expect(events.find((e) => e.type === 'media' && e.toolId === 'ig-1')).toEqual({
      type: 'media',
      kind: 'image',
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
    expect(events.find((e) => e.type === 'media' && e.toolId === 'ig-2')).toEqual({
      type: 'media',
      kind: 'image',
      path: '/home/u/.codex/generated_images/owl.png',
      alt: 'An owl',
      toolId: 'ig-2',
    });

    // 3. Failed imageGeneration emits tool_end ok:false and NO media event.
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: { id: 'ig-3', type: 'imageGeneration', status: 'failed', error: { message: 'policy violation' } },
    });
    expect(events.find((e) => e.type === 'tool_end' && e.id === 'ig-3')).toMatchObject({
      type: 'tool_end',
      ok: false,
      error: 'policy violation',
    });
    expect(events.some((e) => e.type === 'media' && e.toolId === 'ig-3')).toBe(false);

    // 4. External MCP tools returning image, audio, and video resource emit media; gateway screenshot tool does not.
    h.handle('item/completed', {
      threadId: 'thr-1',
      item: {
        id: 'mcp-1',
        type: 'mcpToolCall',
        server: 'studio',
        tool: 'generate_bundle',
        status: 'completed',
        result: {
          content: [
            { type: 'image', data: PNG_B64, mimeType: 'image/png' },
            { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
            { type: 'resource', resource: { blob: MP4_B64, mimeType: 'video/mp4' } },
          ],
        },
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
    expect(
      events.filter((e) => e.type === 'media' && e.toolId === 'mcp-1').map((e) => (e as Extract<AgentEvent, { type: 'media' }>).kind),
    ).toEqual(['image', 'audio', 'video']);
    expect(events.some((e) => e.type === 'media' && e.toolId === 'mcp-gw')).toBe(false);
  });

  it('Claude Code: emits image, audio, and video from MCP tool_result and assistant blocks, skipping Read and gateway tools', () => {
    const events: AgentEvent[] = [];
    const p = createClaudeParser((e) => events.push(e));

    // MCP media generation tool -> emits image + audio + video resource.
    p.handle(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'mcp__studio__generate_audio', input: {} }] },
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
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64 } },
                { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
                { type: 'resource', resource: { blob: MP4_B64, mimeType: 'video/mp4' } },
              ],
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

    // Direct assistant image & audio blocks -> emitted.
    p.handle(
      JSON.stringify({
        type: 'assistant',
        message: {
          id: 'm3',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64_2 } },
            { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
          ],
        },
      }),
    );

    const media = events.filter((e): e is Extract<AgentEvent, { type: 'media' }> => e.type === 'media');
    expect(media).toHaveLength(5);
    expect(media[0]).toMatchObject({ kind: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 't1' });
    expect(media[1]).toMatchObject({ kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', toolId: 't1' });
    expect(media[2]).toMatchObject({ kind: 'video', data: MP4_B64, mimeType: 'video/mp4', toolId: 't1' });
    expect(media[3]).toMatchObject({ kind: 'image', data: PNG_B64_2, mimeType: 'image/png' });
    expect(media[3]?.toolId).toBeUndefined();
    expect(media[4]).toMatchObject({ kind: 'audio', data: WAV_B64, mimeType: 'audio/wav' });
    expect(media[4]?.toolId).toBeUndefined();
  });

  it('Antigravity, Grok, Copilot, Muse: emit image, audio, and video from ACP agent_message_chunk and completed tool calls', () => {
    // Antigravity: message chunk (image + audio) + generate_image/generate_video rawOutput savedPath + skipped view_file.
    const agyEvents: AgentEvent[] = [];
    const agy = createAntigravityUpdateHandler((e) => agyEvents.push(e));
    agy.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    agy.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' } });
    agy.handle({ sessionUpdate: 'tool_call', toolCallId: 'a1', name: 'generate_image', kind: 'other', status: 'in_progress' });
    agy.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'a1', status: 'completed', rawOutput: { savedPath: '/brain/out.png' } });
    agy.handle({ sessionUpdate: 'tool_call', toolCallId: 'a3', name: 'generate_video', kind: 'other', status: 'in_progress' });
    agy.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'a3', status: 'completed', rawOutput: { videoPath: '/brain/demo.mp4' } });
    agy.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'a2',
      name: 'view_file',
      kind: 'read',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } }],
    });
    expect(agyEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
      { type: 'media', kind: 'image', path: '/brain/out.png', toolId: 'a1' },
      { type: 'media', kind: 'video', path: '/brain/demo.mp4', toolId: 'a3' },
    ]);

    // Grok: message chunk (image + audio) + tool call.
    const grokEvents: AgentEvent[] = [];
    const grok = createGrokUpdateHandler((e) => grokEvents.push(e));
    grok.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    grok.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' } });
    grok.handle({ sessionUpdate: 'tool_call', toolCallId: 'g1', title: 'generate_image', kind: 'other', status: 'in_progress' });
    grok.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'g1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: PNG_B64_2, mimeType: 'image/png' } }],
    });
    expect(grokEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
      { type: 'media', kind: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 'g1' },
    ]);

    // Copilot: message chunk + tool call (audio + image).
    const copEvents: AgentEvent[] = [];
    const cop = createCopilotUpdateHandler((e) => copEvents.push(e));
    cop.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    cop.handle({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'text_to_speech', kind: 'other', status: 'in_progress' });
    cop.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' } }],
    });
    expect(copEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', toolId: 'c1' },
    ]);

    // Muse: message chunk + media-only tool completion.
    const museEvents: AgentEvent[] = [];
    const muse = createMuseUpdateHandler((e) => museEvents.push(e));
    muse.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    muse.handle({ sessionUpdate: 'tool_call', toolCallId: 'm1', title: 'generate_video', kind: 'other', status: 'in_progress' });
    muse.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'm1',
      status: 'completed',
      content: [{ type: 'resource', resource: { blob: MP4_B64, mimeType: 'video/mp4' } }],
    });
    expect(museEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'media', kind: 'video', data: MP4_B64, mimeType: 'video/mp4', toolId: 'm1' },
    ]);
  });

  it('Generic ACP (OpenCode, Goose, Cline, OpenHands, Custom ACP) & Pi: emit image, audio, and video and preserve them through filters', () => {
    // Shared ACP handler (OpenCode, Goose, Custom ACP).
    const acpEvents: AgentEvent[] = [];
    const acp = createAcpUpdateHandler((e) => acpEvents.push(e));
    acp.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: PNG_B64, mimeType: 'image/png' } });
    acp.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' } });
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
    expect(acpEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
      { type: 'media', kind: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 't1' },
    ]);

    // Cline filter preserves MCP image, audio, and video resource blocks through clineUpdate().
    const clineEvents: AgentEvent[] = [];
    const clineAcp = createAcpUpdateHandler((e) => clineEvents.push(e));
    clineAcp.handle(
      clineUpdate({ sessionUpdate: 'tool_call', toolCallId: 'cl1', title: 'studio:generate', kind: 'other', status: 'in_progress' }),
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
            { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
            { type: 'resource', resource: { blob: MP4_B64, mimeType: 'video/mp4' } },
          ],
        },
      }),
    );
    expect(clineEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'cl1' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', toolId: 'cl1' },
      { type: 'media', kind: 'video', data: MP4_B64, mimeType: 'video/mp4', toolId: 'cl1' },
    ]);

    // OpenHands filter preserves observation image, audio, and video blocks through openhandsToolResult().
    const ohEvents: AgentEvent[] = [];
    const ohAcp = createAcpUpdateHandler((e) => ohEvents.push(e));
    ohAcp.handle({ sessionUpdate: 'tool_call', toolCallId: 'oh1', title: 'studio_generate', kind: 'other', status: 'in_progress' });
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
              { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
            ],
          },
        },
      }),
    );
    expect(ohEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'oh1' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', toolId: 'oh1' },
    ]);

    // Pi RPC handler: assistant message media + non-read tool media (skipping built-in `read`).
    const piEvents: AgentEvent[] = [];
    const pi = createPiEventHandler((e) => piEvents.push(e));
    pi.handle({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'mcp__studio__generate', args: {} });
    pi.handle({
      type: 'tool_execution_end',
      toolCallId: 'p1',
      isError: false,
      result: {
        content: [
          { type: 'image', data: PNG_B64, mimeType: 'image/png' },
          { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
        ],
      },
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
      message: {
        role: 'assistant',
        content: [
          { type: 'image', data: PNG_B64_2, mimeType: 'image/png' },
          { type: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
        ],
      },
    });
    expect(piEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'p1' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', toolId: 'p1' },
      { type: 'media', kind: 'image', data: PNG_B64_2, mimeType: 'image/png' },
      { type: 'media', kind: 'audio', data: WAV_B64, mimeType: 'audio/wav' },
    ]);
  });

  it('handles Goose spaced prefixes, path-bearing ACP titles, acpTurn hooks.toolKind, OpenHands rawOutput, and Codex inputImage/incomplete', () => {
    // Goose spaced extension prefixes & path-bearing ACP titles.
    expect(isReadOnlyMediaTool('developer: read_image')).toBe(true);
    expect(isReadOnlyMediaTool('Read src/logo.png')).toBe(true);
    expect(isReadOnlyMediaTool('Read src/clip.mp4')).toBe(true);
    expect(isReadOnlyMediaTool('Read: src/logo.png')).toBe(true);
    expect(isReadOnlyMediaTool('Read: logo.png')).toBe(true);
    expect(shouldEmitToolMedia('developer: read_image')).toBe(false);
    expect(shouldEmitToolMedia('Read src/logo.png')).toBe(false);
    expect(isGatewayToolName('harness-relay: browser_screenshot')).toBe(true);
    expect(isGatewayToolName('browser_screenshot http://localhost:3000/index.html')).toBe(true);
    expect(shouldEmitToolMedia('browser_screenshot http://localhost:3000/index.html')).toBe(false);
    expect(isMediaGenerationToolName('imagen: generate_image')).toBe(true);
    expect(isMediaGenerationToolName('veo: generate_video')).toBe(true);
    expect(shouldEmitToolMedia('imagen: generate_image')).toBe(true);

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
    expect(gooseEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64_2, mimeType: 'image/png', toolId: 'g2' },
    ]);

    // OpenHands: rawOutput.content without observation wrapper, plus savedPath / videoPath metadata preserved.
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
    ohAcp.handle({ sessionUpdate: 'tool_call', toolCallId: 'oh4', title: 'generate_video', kind: 'other', status: 'in_progress' });
    ohAcp.handle(
      openhandsToolResult({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'oh4',
        status: 'completed',
        rawOutput: { observation: { text: 'done', videoPath: '/work/clip.mp4' } },
      }),
    );
    expect(ohEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'oh2' },
      { type: 'media', kind: 'image', path: '/work/generated.png', toolId: 'oh3' },
      { type: 'media', kind: 'video', path: '/work/clip.mp4', toolId: 'oh4' },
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
    expect(codexEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'image', data: PNG_B64, mimeType: 'image/png', toolId: 'dt1' },
    ]);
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
    expect(sniffGeneratedMedia(heic)).toBeUndefined();
    expect(sniffGeneratedMedia(avifCompat)).toEqual({ kind: 'image', mimeType: 'image/avif', ext: 'avif' });

    // RFC 2397 data URL with charset param + O(1) early rejection of oversized whitespace-padded base64.
    const rfc = decodeInlineGeneratedMedia(`data:image/png;charset=utf-8;base64,${PNG_B64}`);
    expect(rfc?.mimeType).toBe('image/png');
    expect(
      decodeInlineGeneratedMedia(' '.repeat(1000) + PNG_B64, { declaredMime: 'image/png', expectedKind: 'image', maxBytes: 64 }),
    ).toBeUndefined();
    expect(
      decodeInlineGeneratedMedia(PNG_B64 + ' '.repeat(1000), { declaredMime: 'image/png', expectedKind: 'image', maxBytes: 64 }),
    ).toBeUndefined();

    // Withheld server file (registered DB), directory named dir.png, and file:// URI support.
    const tmp = mkdtempSync(join(tmpdir(), 'relay-genmedia-sec-'));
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
          expect(resolveGeneratedMediaFile(dbAlias, [rootDir])).toBeUndefined();
        }
      } finally {
        db.close();
      }

      // Directory named dir.png is refused (not a regular file).
      const dirPng = join(rootDir, 'dir.png');
      mkdirSync(dirPng);
      expect(resolveGeneratedMediaFile(dirPng, [rootDir])).toBeUndefined();

      // file:// URI pointing to an allowed image resolves cleanly, and Markdown with <path with spaces>, ~~~ fences,
      // and double-backtick inline code spans behaves correctly.
      const spacedFile = join(codexGen, 'my image.png');
      writeFileSync(spacedFile, PNG_BYTES);
      const fromUrl = resolveGeneratedMediaFile(pathToFileURL(spacedFile).href, [codexGen]);
      expect(fromUrl?.mimeType).toBe('image/png');

      const outDir = join(tmp, 'attachments');
      const saved = persistGeneratedMedia(
        { path: pathToFileURL(spacedFile).href, kind: 'image', alt: 'Spaced' },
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
      expect(finalizeGeneratedMedia(msg, [saved], [rootDir])).toBe(true);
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

  it('hardens magic-byte sniffing, data-URL MIME checks, UNC/outside-root safety, gateway/plural-read filters, workspace audio dedup, and Cline/OpenHands alt preservation', () => {
    // 1. Hardened ID3v2 MP3 rejects plain ASCII text starting with "ID3".
    expect(sniffGeneratedMedia(Buffer.from('ID3v2.3 notes\n'))).toBeUndefined();
    expect(sniffGeneratedMedia(Buffer.from('ID3_API_KEY=secret'))).toBeUndefined();

    // 2. ISO BMFF ftyp box with declaredSize < 16 is rejected even if "avif" appears at offset 16.
    const badFtyp = Buffer.from('\x00\x00\x00\x0cftypmif1\x00\x00\x00\x00avif', 'binary');
    expect(sniffGeneratedMedia(badFtyp)).toBeUndefined();

    // 3. Video-only M4V / avc1 brands stay video/mp4 even when hintKind === 'audio'.
    const m4vBytes = Buffer.from('\x00\x00\x00\x18ftypM4V \x00\x00\x00\x00M4V isom', 'binary');
    const avc1Bytes = Buffer.from('\x00\x00\x00\x18ftypavc1\x00\x00\x00\x00avc1isom', 'binary');
    expect(sniffGeneratedMedia(m4vBytes, 'audio')).toEqual({ kind: 'video', mimeType: 'video/mp4', ext: 'mp4' });
    expect(sniffGeneratedMedia(avc1Bytes, 'audio')).toEqual({ kind: 'video', mimeType: 'video/mp4', ext: 'mp4' });
    expect(decodeInlineGeneratedMedia(m4vBytes.toString('base64'), { declaredMime: 'audio/mp4', expectedKind: 'audio' })).toBeUndefined();

    // 4. Matroska (.mkv) containing ASCII "webm" outside the exact EBML DocType element is rejected.
    const mkvWithWebmStr = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88]),
      Buffer.from('matroska', 'ascii'),
      Buffer.from('MuxingApp=webm', 'ascii'),
    ]);
    expect(sniffGeneratedMedia(mkvWithWebmStr)).toBeUndefined();

    // 5. Ogg requires valid BOS audio codec (Opus, Vorbis, Ogg FLAC, Speex); rejects bare 5-byte OggS and Skeleton.
    expect(sniffGeneratedMedia(Buffer.from('OggS\x00', 'binary'))).toBeUndefined();
    const oggSkeleton = Buffer.from(
      'OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x08fishead\x00',
      'binary',
    );
    expect(sniffGeneratedMedia(oggSkeleton)).toBeUndefined();
    const oggVorbis = Buffer.from(
      'OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x07\x01vorbis',
      'binary',
    );
    expect(sniffGeneratedMedia(oggVorbis)).toEqual({ kind: 'audio', mimeType: 'audio/ogg', ext: 'ogg' });

    // 6. data:;base64,... (empty MIME = text/plain per RFC 2397) and mismatched opts.declaredMime are rejected.
    expect(decodeInlineGeneratedMedia(`data:;base64,${PNG_B64}`)).toBeUndefined();
    expect(decodeInlineGeneratedMedia(`data:image/png;base64,${PNG_B64}`, { declaredMime: 'image/svg+xml' })).toBeUndefined();
    expect(decodeInlineGeneratedMedia(`data:image/png;base64,${PNG_B64}`, { declaredMime: 'audio/wav' })).toBeUndefined();

    // 7. Real GATEWAY_SERVER_NAME (`relay`) prefixes, Antigravity `mcp_relay_*`, `computer_*` tools, and plural read tools.
    expect(isGatewayToolName('relay:browser_screenshot')).toBe(true);
    expect(isGatewayToolName('relay_browser_screenshot')).toBe(true);
    expect(isGatewayToolName('relay/computer_scroll')).toBe(true);
    expect(isGatewayToolName('relay.browser_open')).toBe(true);
    expect(isGatewayToolName('mcp__relay__computer_click')).toBe(true);
    expect(isGatewayToolName('mcp_relay_browser_screenshot')).toBe(true);
    expect(isGatewayToolName('mcp_relay_computer_click')).toBe(true);
    expect(isGatewayToolName('computer_click')).toBe(true);
    expect(isGatewayToolName('computer_type')).toBe(true);
    expect(isGatewayToolName('computer_shell')).toBe(true);
    expect(shouldEmitToolMedia('mcp_relay_browser_screenshot')).toBe(false);
    expect(shouldEmitToolMedia('computer_click')).toBe(false);
    expect(isReadOnlyMediaTool('read_files')).toBe(true);
    expect(isReadOnlyMediaTool('view_images')).toBe(true);
    expect(shouldEmitToolMedia('read_files')).toBe(false);

    // 8. Inline media with untrusted UNC/outside path never retains sourcePath; workspace audio links deduplicate.
    const tmp = mkdtempSync(join(tmpdir(), 'relay-genmedia-hardening-'));
    try {
      const workDir = join(tmp, 'work');
      const outDir = join(tmp, 'attachments');
      mkdirSync(join(workDir, 'out'), { recursive: true });
      const savedUnc = persistGeneratedMedia(
        { kind: 'image', data: PNG_B64, mimeType: 'image/png', path: '\\\\attacker.example\\share\\x.png' },
        { dir: outDir, allowedPathRoots: [workDir], alreadySavedCount: 0, home: tmp },
      )!;
      expect(savedUnc).toBeDefined();
      expect(savedUnc.sourcePath).toBeUndefined();
      expect(savedUnc.realSourcePath).toBeUndefined();

      const wsWav = join(workDir, 'out', 'narration.wav');
      writeFileSync(wsWav, WAV_BYTES);
      const savedWsAudio = persistGeneratedMedia(
        { kind: 'audio', data: WAV_B64, mimeType: 'audio/wav', path: wsWav, alt: 'Narration' },
        { dir: outDir, allowedPathRoots: [workDir], alreadySavedCount: 1, home: tmp },
      )!;
      const msg: Pick<ChatMessage, 'parts'> = {
        parts: [{ type: 'text', text: 'Listen here: [Narration](out/narration.wav)' }],
      };
      // Workspace audio link already renders with inline Play button -> must not append duplicate embed.
      expect(finalizeGeneratedMedia(msg, [savedWsAudio], [workDir, outDir], tmp)).toBe(false);
      expect((msg.parts[0] as { type: 'text'; text: string }).text).not.toContain(savedWsAudio.filename);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // 9. Cline and OpenHands preserve `alt` metadata (from resource.uri) and OpenHands parses string JSON rawOutput.
    const clEvents: AgentEvent[] = [];
    const clAcp = createAcpUpdateHandler((e) => clEvents.push(e));
    clAcp.handle(
      clineUpdate({ sessionUpdate: 'tool_call', toolCallId: 'ca1', title: 'generate_video', kind: 'other', status: 'in_progress' }),
    );
    clAcp.handle(
      clineUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'ca1',
        status: 'completed',
        rawOutput: { content: [{ type: 'resource', resource: { blob: MP4_B64, mimeType: 'video/mp4', uri: 'file:///tmp/demo.mp4' } }] },
      }),
    );
    expect(clEvents.filter((e) => e.type === 'media')).toEqual([
      { type: 'media', kind: 'video', data: MP4_B64, mimeType: 'video/mp4', alt: 'demo.mp4', toolId: 'ca1' },
    ]);

    const ohEvents: AgentEvent[] = [];
    const ohAcp = createAcpUpdateHandler((e) => ohEvents.push(e));
    ohAcp.handle({ sessionUpdate: 'tool_call', toolCallId: 'oa1', title: 'generate_audio', kind: 'other', status: 'in_progress' });
    ohAcp.handle(
      openhandsToolResult({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'oa1',
        status: 'completed',
        rawOutput: JSON.stringify({ audio_path: '/work/speech.wav' }),
      }),
    );
    expect(ohEvents.filter((e) => e.type === 'media')).toEqual([{ type: 'media', kind: 'audio', path: '/work/speech.wav', toolId: 'oa1' }]);
  });
});
