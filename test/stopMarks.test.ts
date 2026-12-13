/*
 * The user's Stops counted in the browser (`src/web/stopMarks.ts`): a message whose sending began before a Stop of theirs
 * in that chat (its files still read, its request still made) is not sent, refused as the server refuses one whose
 * request reached it before the Stop (`STOP_HELD`), the message box keeping it.
 */
import { expect, it, vi } from 'vitest';
import { STOP_HELD } from '../src/shared/types';
import { markStop, preparedSince, stopMark, stoppedSince } from '../src/web/stopMarks';

it('counts the Stops of each chat apart', () => {
  const since = stopMark('one');
  expect(stoppedSince('one', since)).toBe(false);
  markStop('two');
  expect(stoppedSince('one', since)).toBe(false);
  markStop('one');
  expect(stoppedSince('one', since)).toBe(true);
  expect(stoppedSince('one', stopMark('one'))).toBe(false);
  // Nothing taken: nothing outdates it.
  expect(stoppedSince('one', undefined)).toBe(false);
});

it('takes the Stops as Send is pressed, before the message is prepared: one pressed while its files are read outdates it', async () => {
  const [files, since] = await preparedSince('reading', async () => {
    markStop('reading');
    return ['a.txt'];
  });
  expect(files).toEqual(['a.txt']);
  expect(stoppedSince('reading', since)).toBe(true);
  const [, after] = await preparedSince('reading', async () => []);
  expect(stoppedSince('reading', after)).toBe(false);
});

it('never sends a message the user pressed Stop after before it left: refused, as the server would', async () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  const posted: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    posted.push(String(url));
    return Response.json({ ok: true, queued: false });
  });
  try {
    const { loadMessages } = await import('../src/web/i18n');
    await loadMessages('en');
    const { api } = await import('../src/web/api');
    // Send pressed (the mark taken), then Stop while its files were read: it never leaves.
    const since = stopMark('chat');
    await api.stop('chat');
    await expect(api.send('chat', 'late', [], false, undefined, undefined, since)).rejects.toMatchObject({
      status: 409,
      code: STOP_HELD,
      message: 'You pressed Stop after this, so it was not sent: send it again to go on.',
    });
    expect(posted.filter((u) => u.endsWith('/messages'))).toEqual([]);
    // A Stop on a fixed command's card counts too.
    const next = stopMark('chat');
    await api.stopCommand('chat', 'cmd-1');
    await expect(api.send('chat', 'late again', [], false, undefined, undefined, next)).rejects.toMatchObject({ code: STOP_HELD });
    // Sent again: it goes.
    await api.send('chat', 'late', [], false, undefined, undefined, stopMark('chat'));
    expect(posted.filter((u) => u.endsWith('/messages'))).toHaveLength(1);
    // A Stop in another chat outdates nothing here.
    const here = stopMark('chat');
    await api.stop('elsewhere');
    await api.send('chat', 'fine', [], false, undefined, undefined, here);
    expect(posted.filter((u) => u.endsWith('/messages'))).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
