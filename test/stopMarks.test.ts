/*
 * The user's Stops counted in the browser (`src/web/stopMarks.ts`): a message whose sending began before a Stop of theirs
 * in that chat (its files still read, its request still made) is not sent, refused as the server refuses one whose
 * request reached it before the Stop (`STOP_HELD`), the message box keeping it.
 */
import { expect, it, vi } from 'vitest';
import { STOP_HELD } from '../src/shared/types';
import { markStop, preparedSince, sendsStop, stopMark, stoppedSince } from '../src/web/stopMarks';

it('sends a Stop the user pressed only while the team works, never while the lead member reviews or a design waits', () => {
  // Every state the composer and the tray send in (`running`, `locked`, `reviewing`), with the Stop asked for or not
  // (⌘/Ctrl+Enter or Enter; the tray's Send now, which always asks): what is sent while the lead member reviews stops
  // the review alone, whichever key or button sent it, and counts no Stop, here or on the server.
  let rows = 0;
  for (const asks of [false, true])
    for (const running of [false, true])
      for (const locked of [false, true])
        for (const reviewing of [false, true]) {
          const label = JSON.stringify({ asks, running, locked, reviewing });
          expect(sendsStop(asks, { running, locked, reviewing }), label).toBe(asks && running && !locked && !reviewing);
          rows++;
        }
  expect(rows).toBe(16);
  // Spelled out: during the review, ⌘+Enter is Enter, and Skip the review and send now no Stop.
  expect(sendsStop(true, { running: true, locked: false, reviewing: true })).toBe(false);
  expect(sendsStop(true, { running: true, locked: false, reviewing: false })).toBe(true);
});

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
      // The server's own words for it (`stopOutdated`).
      message: 'You pressed Stop after this: do it again to go on',
    });
    expect(posted.filter((u) => u.endsWith('/messages'))).toEqual([]);
    // A Stop on a fixed command's card, meant for its command alone, calls off nothing else, as on the server.
    const next = stopMark('chat');
    await api.stopCommand('chat', 'cmd-1');
    await api.send('chat', 'not late', [], false, undefined, undefined, next);
    expect(posted.filter((u) => u.endsWith('/messages'))).toHaveLength(1);
    // Sent again: it goes.
    await api.send('chat', 'late', [], false, undefined, undefined, stopMark('chat'));
    expect(posted.filter((u) => u.endsWith('/messages'))).toHaveLength(2);
    // A Stop in another chat outdates nothing here.
    const here = stopMark('chat');
    await api.stop('elsewhere');
    await api.send('chat', 'fine', [], false, undefined, undefined, here);
    expect(posted.filter((u) => u.endsWith('/messages'))).toHaveLength(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps an earlier attempt of a message it does not send for a Stop: sent again, it is the same request, never twice', async () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  const ids: string[] = [];
  let lost = true;
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (String(url).endsWith('/messages')) ids.push((JSON.parse(init!.body!) as { requestId: string }).requestId);
    // The first attempt's answer is lost on the way back: it may have reached the server.
    if (lost) {
      lost = false;
      throw new TypeError('network');
    }
    return Response.json({ ok: true, queued: false });
  });
  try {
    const { loadMessages } = await import('../src/web/i18n');
    await loadMessages('en');
    const { api } = await import('../src/web/api');
    await expect(api.send('kept', 'once', [], false, undefined, undefined, stopMark('kept'))).rejects.toThrow();
    // Sent again, then Stop while it was prepared: not sent, the first attempt's request kept.
    const since = stopMark('kept');
    await api.stop('kept');
    await expect(api.send('kept', 'once', [], false, undefined, undefined, since)).rejects.toMatchObject({ code: STOP_HELD });
    await api.send('kept', 'once', [], false, undefined, undefined, stopMark('kept'));
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('counts Stop and ask this instead as a Stop the user pressed, as the server does: once, as it leaves, never outdating itself', async () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  const posted: { text: string; interrupt?: boolean }[] = [];
  let lost = false;
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (String(url).endsWith('/messages')) posted.push(JSON.parse(init!.body!) as { text: string; interrupt?: boolean });
    if (lost) {
      lost = false;
      throw new TypeError('network');
    }
    return Response.json({ ok: true, queued: false });
  });
  try {
    const { loadMessages } = await import('../src/web/i18n');
    await loadMessages('en');
    const { api } = await import('../src/web/api');
    // A message whose files are still read, then Stop and ask this instead: that one goes, the earlier one never.
    const earlier = stopMark('asks');
    const own = stopMark('asks');
    await api.send('asks', 'ask this instead', [], true, undefined, undefined, own);
    expect(stopMark('asks')).toBe(own + 1);
    await expect(api.send('asks', 'earlier', [], false, undefined, undefined, earlier)).rejects.toMatchObject({ code: STOP_HELD });
    expect(posted.map((p) => p.text)).toEqual(['ask this instead']);
    // An ordinary message counts nothing (one that stops the lead member's review included: nobody pressed Stop).
    const before = stopMark('asks');
    await api.send('asks', 'plain', [], false, undefined, undefined, before);
    expect(stopMark('asks')).toBe(before);
    // Its answer lost on the way back, it is sent again as the same request (which the server took or will take once):
    // counted once.
    lost = true;
    const first = stopMark('asks');
    await expect(api.send('asks', 'ask again', [], true, undefined, undefined, first)).rejects.toThrow();
    expect(stopMark('asks')).toBe(first + 1);
    await api.send('asks', 'ask again', [], true, undefined, undefined, stopMark('asks'));
    expect(stopMark('asks')).toBe(first + 1);
    expect(posted.filter((p) => p.text === 'ask again')).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
