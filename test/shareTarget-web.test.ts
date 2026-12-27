import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  claimPendingShare,
  decodeBase64Bytes,
  filesFromIntake,
  parseShareLaunchParams,
  resetShareClaimCache,
  stripShareLaunchParams,
} from '../src/web/shareTarget';

describe('client shareTarget helpers and PWA manifest/SW contract', () => {
  it('parses and strips share launch query parameters while preserving hash and unrelated params', () => {
    expect(parseShareLaunchParams('?shared=abc-123')).toEqual({ kind: 'shared', id: 'abc-123' });
    expect(parseShareLaunchParams('?intake=xyz_987')).toEqual({ kind: 'intake', id: 'xyz_987' });
    expect(parseShareLaunchParams('?share_error=sw')).toEqual({ kind: 'error', reason: 'sw' });
    expect(parseShareLaunchParams('?foo=bar')).toBeNull();

    expect(stripShareLaunchParams('https://mac.ts.net/?shared=abc&keep=1#/new')).toBe('https://mac.ts.net/?keep=1#/new');
    expect(stripShareLaunchParams('https://mac.ts.net/?intake=xyz#/new')).toBe('https://mac.ts.net/#/new');
    expect(stripShareLaunchParams('https://mac.ts.net/#/new')).toBe('https://mac.ts.net/#/new');
  });

  it('decodes base64 intake files into browser File objects', async () => {
    const bytes = decodeBase64Bytes(Buffer.from('hello world').toString('base64'));
    expect(new TextDecoder().decode(bytes)).toBe('hello world');

    const files = filesFromIntake({
      files: [
        {
          name: 'report.txt',
          mimeType: 'text/plain',
          size: 11,
          data: Buffer.from('hello world').toString('base64'),
        },
      ],
    });
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('report.txt');
    expect(files[0]!.type).toBe('text/plain');
    expect(await files[0]!.text()).toBe('hello world');
  });

  it('deduplicates concurrent StrictMode claims for the same intake or browser share ID', async () => {
    resetShareClaimCache();
    const claimIntake = vi.fn().mockResolvedValue({
      id: 'in-1',
      text: 'Please review',
      files: [
        {
          name: 'spec.pdf',
          mimeType: 'application/pdf',
          size: 4,
          data: Buffer.from('%PDF').toString('base64'),
        },
      ],
      createdAt: 1,
      expiresAt: 999,
    });

    const [a, b] = await Promise.all([
      claimPendingShare({ kind: 'intake', id: 'in-1' }, { claimIntake }),
      claimPendingShare({ kind: 'intake', id: 'in-1' }, { claimIntake }),
    ]);
    expect(claimIntake).toHaveBeenCalledTimes(1);
    expect(a.ok).toBe(true);
    expect(b).toBe(a);
    if (a.ok) {
      expect(a.data.source).toBe('ios');
      expect(a.data.prompt).toBe('Please review');
      expect(a.data.files).toHaveLength(1);
      expect(a.data.files[0]!.name).toBe('spec.pdf');
    }

    const claimBrowser = vi.fn().mockResolvedValue({
      id: 'sh-1',
      createdAt: 1,
      title: 'Shared photo',
      files: [new File(['img'], 'photo.png', { type: 'image/png' })],
    });
    const br = await claimPendingShare({ kind: 'shared', id: 'sh-1' }, { claimIntake, claimBrowser });
    expect(br.ok).toBe(true);
    if (br.ok) {
      expect(br.data.source).toBe('android');
      expect(br.data.prompt).toBe('Shared photo');
      expect(br.data.files[0]!.name).toBe('photo.png');
    }

    const padded = new Uint8Array([0, 65, 66, 67, 0]);
    const claimPortable = vi.fn().mockResolvedValue({
      id: 'sh-2',
      createdAt: 2,
      text: 'Portable bytes',
      files: [
        { name: 'buf.bin', type: 'application/octet-stream', data: new TextEncoder().encode('hello').buffer },
        { name: 'slice.txt', type: 'text/plain', data: padded.subarray(1, 4) },
      ],
    });
    const portable = await claimPendingShare({ kind: 'shared', id: 'sh-2' }, { claimIntake, claimBrowser: claimPortable });
    expect(portable.ok).toBe(true);
    if (portable.ok) {
      expect(portable.data.files).toHaveLength(2);
      expect(await portable.data.files[0]!.text()).toBe('hello');
      expect(await portable.data.files[1]!.text()).toBe('ABC');
    }

    expect(await claimPendingShare({ kind: 'error', reason: 'sw' }, { claimIntake })).toEqual({ ok: false, reason: 'sw' });
    expect(await claimPendingShare({ kind: 'error', reason: 'too_large' }, { claimIntake })).toEqual({ ok: false, reason: 'too_large' });
  });

  it('declares valid Web Share Target Level 2 in manifest.webmanifest and handles /share-target in sw.js', () => {
    const manifest = JSON.parse(readFileSync(new URL('../src/web/public/manifest.webmanifest', import.meta.url), 'utf8')) as {
      share_target?: {
        action: string;
        method: string;
        enctype: string;
        params: { title?: string; text?: string; url?: string; files?: { name: string; accept: string[] }[] };
      };
    };
    expect(manifest.share_target).toBeDefined();
    expect(manifest.share_target?.action).toBe('/share-target');
    expect(manifest.share_target?.method).toBe('POST');
    expect(manifest.share_target?.enctype).toBe('multipart/form-data');
    expect(manifest.share_target?.params.files?.[0]?.name).toBe('files');
    expect(manifest.share_target?.params.files?.[0]?.accept).toContain('*/*');

    const sw = readFileSync(new URL('../src/web/public/sw.js', import.meta.url), 'utf8');
    expect(sw).toContain("u.pathname !== '/share-target'");
    expect(sw).toContain('relay-share-target');
    expect(sw).toContain('Response.redirect');
  });
});
