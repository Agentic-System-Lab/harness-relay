import { devices } from '@playwright/test';
import { expect, test } from '../fixtures';
import { chooseChatAction, composerRowOffset, finishedReply, openTeamChat, replies, send, settled } from '../support/app';
import { withClis } from '../support/clis';
import { fakeGithub, openShared } from '../support/share';

withClis('codex', 'grok');

/** Selects the first occurrence of `needle` inside `container` using the browser Selection API. */
async function selectTextIn(locator: ReturnType<import('@playwright/test').Page['locator']>, needle: string) {
  await locator.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const idx = (n as Text).data.indexOf(text);
      if (idx < 0) continue;
      const range = document.createRange();
      range.setStart(n, idx);
      range.setEnd(n, idx + text.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return;
    }
    throw new Error(`Could not find text "${text}" to select`);
  }, needle);
}

test.describe('private side follow-ups', () => {
  test('whole-reply and text-selection follow-ups run in a side panel, stay isolated from teammates, show history cues, and work on the share page', async ({
    page,
    context,
    relay,
  }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'QA', provider: 'claude' },
        { name: 'Dev', provider: 'codex' },
      ],
      { mode: 'roundtable' },
      'Release check',
    );
    await send(page, 'Check the release login timeout and retry backoff');
    await finishedReply(page, 'QA');
    await finishedReply(page, 'Dev');
    await settled(relay, id);

    const qaReply = replies(page, 'QA').first();
    const devReply = replies(page, 'Dev').first();

    // 1. Whole-reply side follow-up on Dev opens the right-hand side panel (with attachment + voice controls).
    await devReply.getByRole('button', { name: 'Ask @Dev a follow-up question', exact: true }).click();
    const devPanel = page.getByRole('region', { name: 'Follow up with @Dev' });
    await expect(devPanel).toBeVisible();
    await expect(page.locator('.chat')).toHaveClass(/previewing/);
    await expect(devPanel.locator('.attach-button')).toBeVisible();
    await expect(devPanel.locator('.mic-button')).toBeVisible();

    // Attach a file alongside the private question.
    await devPanel
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: 'trace.log',
        mimeType: 'text/plain',
        buffer: Buffer.from('PRIVATE_SIDE_LOG_LINE'),
      });
    await expect(devPanel.locator('.attach-tray')).toContainText('trace.log');
    await devPanel.locator('textarea').fill('PRIVATE_WHOLE_QUESTION why did you say that?');
    await devPanel.locator('textarea').press('Enter');
    await expect(devPanel.locator('.side-follow-up-msg.user')).toContainText('PRIVATE_WHOLE_QUESTION');
    await expect(devPanel.locator('.side-follow-up-msg.user .file-chip')).toContainText('trace.log');
    await expect(devPanel.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(devPanel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);

    // Main conversation message count did NOT grow.
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await expect(replies(page, 'QA')).toHaveCount(1);
    await expect(replies(page, 'Dev')).toHaveCount(1);

    // Close panel -> Dev's follow-up button changed visually to indicate history (count = 1).
    await devPanel.getByRole('button', { name: 'Close' }).click();
    await expect(devPanel).toBeHidden();
    const devHistoryBtn = devReply.getByRole('button', { name: 'View follow-up history with @Dev (1)' });
    await expect(devHistoryBtn).toBeVisible();
    await expect(devHistoryBtn).toHaveClass(/follow-up-has-history/);
    await expect(devHistoryBtn.locator('.follow-up-history-count')).toHaveText('1');

    // 2. Text-selection side follow-up on QA shows floating trigger, opens panel with quote, and highlights the passage.
    await selectTextIn(qaReply.locator('.markdown').first(), 'login timeout');
    const selTrigger = page.locator('.selection-follow-up-trigger');
    await expect(selTrigger).toBeVisible();
    await expect(selTrigger).toContainText('Ask @QA');
    await selTrigger.click();

    const qaPanel = page.getByRole('region', { name: 'Follow up with @QA' });
    await expect(qaPanel).toBeVisible();
    await expect(qaPanel.locator('.side-follow-up-quote')).toContainText('login timeout');
    await qaPanel.locator('textarea').fill('PRIVATE_SELECTION_QUESTION what is the threshold?');
    await qaPanel.locator('textarea').press('Enter');
    await expect(qaPanel.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(qaPanel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    // Claude side follow-up reply footer displays reported USD cost alongside duration/tokens.
    await expect(qaPanel.locator('.side-follow-up-msg.agent .side-follow-up-msg-foot .msg-meta')).toContainText(/\$\d+\.\d{3}/);

    await qaPanel.getByRole('button', { name: 'Close' }).click();
    await expect(qaPanel).toBeHidden();

    // Selected text in QA's reply now has colored background highlight (<mark class="side-follow-up-mark">).
    const qaMark = qaReply.locator('mark.side-follow-up-mark');
    await expect(qaMark).toBeVisible();
    await expect(qaMark).toHaveText('login timeout');
    const bg = await qaMark.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');

    // Clicking the highlighted text opens the side follow-up history directly.
    await qaMark.click();
    await expect(qaPanel).toBeVisible();
    await expect(qaPanel.locator('.side-follow-up-msg.user')).toContainText('PRIVATE_SELECTION_QUESTION');

    // Also create a whole-reply follow-up on QA's same reply -> thread switcher tabs appear.
    await qaPanel.getByRole('button', { name: 'Close' }).click();
    await qaReply.getByRole('button', { name: 'Ask @QA a follow-up question', exact: true }).click();
    await expect(qaPanel).toBeVisible();
    await qaPanel.locator('textarea').fill('PRIVATE_QA_WHOLE_QUESTION second thread on QA');
    await qaPanel.locator('textarea').press('Enter');
    await expect(qaPanel.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(qaPanel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    // Claude side follow-up reply footer displays reported USD cost alongside duration/tokens.
    await expect(qaPanel.locator('.side-follow-up-msg.agent .side-follow-up-msg-foot .msg-meta')).toContainText(/\$\d+\.\d{3}/);
    // Thread switcher tabs show both "Whole reply" and the quoted passage, and switching works.
    const tabs = qaPanel.locator('.side-follow-up-tab');
    await expect(tabs).toHaveCount(2);
    await tabs.filter({ hasText: 'login timeout' }).click();
    await expect(qaPanel.locator('.side-follow-up-msg.user')).toContainText('PRIVATE_SELECTION_QUESTION');
    await qaPanel.getByRole('button', { name: 'Show in reply' }).click();
    await qaPanel.getByRole('button', { name: 'Close' }).click();

    // 3. Isolation: a new main-chat message never leaks private side follow-ups into teammates' prompts.
    const logBefore = relay.fakeLog().length;
    await send(page, 'Everyone summarize the next action');
    await expect(replies(page, 'Dev')).toHaveCount(2);
    await settled(relay, id);
    const newEntries = relay.fakeLog().slice(logBefore);
    expect(newEntries.length).toBeGreaterThanOrEqual(2);
    for (const entry of newEntries) {
      const raw = JSON.stringify(entry);
      expect(raw).not.toContain('PRIVATE_WHOLE_QUESTION');
      expect(raw).not.toContain('PRIVATE_SELECTION_QUESTION');
    }

    // 4. Reload preserves both the changed button and the highlighted passage, and both reopen history.
    await page.reload();
    await expect(replies(page, 'Dev').first().getByRole('button', { name: 'View follow-up history with @Dev (1)' })).toBeVisible();
    await expect(replies(page, 'QA').first().locator('mark.side-follow-up-mark')).toHaveText('login timeout');
    await replies(page, 'Dev').first().getByRole('button', { name: 'View follow-up history with @Dev (1)' }).click();
    await expect(page.getByRole('region', { name: 'Follow up with @Dev' }).locator('.side-follow-up-msg.user')).toContainText(
      'PRIVATE_WHOLE_QUESTION',
    );
    await page.getByRole('region', { name: 'Follow up with @Dev' }).getByRole('button', { name: 'Close' }).click();

    // 5. Share page (zero-JS sandboxed iframe): both changed button and colored highlight are visible and open history via :target!
    await chooseChatAction(page, 'Share');
    const dialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const link = await dialog.locator('.share-link-row input').inputValue();
    await dialog.getByRole('button', { name: 'Close' }).click();

    const { page: shareTab, frame } = await openShared(context, fakeGithub(relay), link);
    const sharedDevLink = frame.getByRole('link', { name: 'View follow-up history with @Dev (1)' });
    await expect(sharedDevLink).toBeVisible();
    await expect(sharedDevLink.locator('.follow-up-history-count')).toHaveText('1');
    await sharedDevLink.click();
    const sharedDevPanel = frame.locator('.share-side-follow-up:target');
    await expect(sharedDevPanel).toBeVisible();
    await expect(sharedDevPanel).toContainText('PRIVATE_WHOLE_QUESTION');
    await expect(sharedDevPanel.locator('.file-chip')).toContainText('trace.log');
    // Verify the close X SVG is centered horizontally and vertically within its button.
    const closeBox = (await sharedDevPanel.locator('.share-side-close').boundingBox())!;
    const closeSvgBox = (await sharedDevPanel.locator('.share-side-close svg').boundingBox())!;
    expect(Math.abs(closeBox.x + closeBox.width / 2 - (closeSvgBox.x + closeSvgBox.width / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(closeBox.y + closeBox.height / 2 - (closeSvgBox.y + closeSvgBox.height / 2))).toBeLessThanOrEqual(1);
    await sharedDevPanel.locator('.share-side-close').click();
    await expect(frame.locator('.share-side-follow-up:target')).toHaveCount(0);

    const sharedQaMark = frame.locator('mark.side-follow-up-mark a.share-follow-up-mark-link');
    await expect(sharedQaMark).toBeVisible();
    await expect(sharedQaMark).toHaveText('login timeout');
    await sharedQaMark.click();
    const sharedQaPanel = frame.locator('.share-side-follow-up:target');
    await expect(sharedQaPanel).toBeVisible();
    await expect(sharedQaPanel.locator('.side-follow-up-quote')).toContainText('login timeout');
    await expect(sharedQaPanel).toContainText('PRIVATE_SELECTION_QUESTION');
    await expect(sharedQaPanel.locator('.side-follow-up-msg-foot .msg-meta')).toContainText(/\$\d+\.\d{3}/);
    await shareTab.close();

    // 6. Sharing "up to" QA's first reply excludes Dev's later side follow-up.
    await qaReply.getByRole('button', { name: 'Share', exact: true }).click();
    const upToDialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await upToDialog.getByRole('button', { name: 'Create share link' }).click();
    const upToLink = await upToDialog.locator('.share-link-row input').inputValue();
    await upToDialog.getByRole('button', { name: 'Close' }).click();

    const { page: upToTab, frame: upToFrame } = await openShared(context, fakeGithub(relay), upToLink);
    await expect(upToFrame.locator('mark.side-follow-up-mark a.share-follow-up-mark-link')).toHaveCount(1);
    await expect(upToFrame.locator('.share-side-follow-up')).toHaveCount(2);
    const upToHtml = await upToFrame.locator('body').innerHTML();
    expect(upToHtml).not.toContain('PRIVATE_WHOLE_QUESTION');
    await upToTab.close();
  });

  test('ignores IME composition Enter (isComposing and Safari keyCode 229), shows reply cost, and lets you edit and resend a question', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Side follow-up IME and edit');
    await send(page, 'Explain retry backoff and cache TTL');
    const reply = await finishedReply(page, 'Claude');
    await settled(relay, id);

    await reply.getByRole('button', { name: 'Ask @Claude a follow-up question', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Follow up with @Claude' });
    await expect(panel).toBeVisible();

    const composerBox = panel.locator('.side-follow-up-input-row textarea');
    await composerBox.fill('閱讀');

    // 1. IME composition Enter (Chromium/Firefox: isComposing=true; Safari: isComposing=false + keyCode=229) must NOT send.
    await composerBox.evaluate((el) => {
      const chromeIme = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
      if (!chromeIme.isComposing) throw new Error('expected synthetic KeyboardEvent.isComposing === true');
      el.dispatchEvent(chromeIme);

      const safariIme = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true, isComposing: false });
      if (safariIme.keyCode !== 229) throw new Error('expected synthetic KeyboardEvent.keyCode === 229');
      el.dispatchEvent(safariIme);
    });
    await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(0);
    await expect(composerBox).toHaveValue('閱讀');

    // Normal Enter sends the first question and shows cost in Claude's reply footer.
    await composerBox.press('Enter');
    await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(1);
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('閱讀');
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(panel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.agent .side-follow-up-msg-foot .msg-meta')).toContainText(/\$\d+\.\d{3}/);

    // Ask a second question so we can verify editing Q1 truncates Q2 and its reply.
    await composerBox.fill('第二個追問');
    await composerBox.press('Enter');
    await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(2);
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(2);
    await expect(panel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);

    // 2. Edit the first question: IME Enter inside the edit box must NOT submit; normal Enter resends and drops Q2.
    const firstUserMsg = panel.locator('.side-follow-up-msg.user').first();
    await firstUserMsg.hover();
    await firstUserMsg.getByRole('button', { name: 'Edit', exact: true }).click();
    const editArea = panel.locator('.side-follow-up-edit-box textarea');
    await expect(editArea).toBeVisible();
    await editArea.fill('閱讀更多細節');

    await editArea.evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true, isComposing: false }));
    });
    await expect(editArea).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(2);

    await editArea.press('Enter');
    await expect(editArea).toBeHidden();
    await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(1);
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('閱讀更多細節');
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(panel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.agent .side-follow-up-msg-foot .msg-meta')).toContainText(/\$\d+\.\d{3}/);

    // 3. On narrow modal (<1100px), Escape while editing cancels ONLY the inline edit box and keeps the dialog open.
    await page.setViewportSize({ width: 768, height: 1024 });
    const narrowDialog = page.getByRole('dialog', { name: 'Follow up with @Claude' });
    await expect(narrowDialog).toBeVisible();
    const narrowUserMsg = narrowDialog.locator('.side-follow-up-msg.user').first();
    await narrowUserMsg.hover();
    await narrowUserMsg.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(narrowDialog.locator('.side-follow-up-edit-box textarea')).toBeVisible();
    await narrowDialog.locator('.side-follow-up-edit-box textarea').press('Escape');
    await expect(narrowDialog.locator('.side-follow-up-edit-box')).toBeHidden();
    await expect(narrowDialog).toBeVisible();

    // Escape from a focused button inside the edit box also cancels only editing without closing the dialog.
    await narrowUserMsg.hover();
    await narrowUserMsg.getByRole('button', { name: 'Edit', exact: true }).click();
    const cancelBtn = narrowDialog.locator('.side-follow-up-edit-box').getByRole('button', { name: 'Cancel' });
    await cancelBtn.focus();
    await cancelBtn.press('Escape');
    await expect(narrowDialog.locator('.side-follow-up-edit-box')).toBeHidden();
    await expect(narrowDialog).toBeVisible();

    // Reload confirms edited thread persisted and main chat stayed untouched.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await replies(page, 'Claude').first().getByRole('button', { name: 'View follow-up history with @Claude (1)' }).click();
    await expect(page.getByRole('region', { name: 'Follow up with @Claude' }).locator('.side-follow-up-msg.user')).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Follow up with @Claude' }).locator('.side-follow-up-msg.user')).toContainText(
      '閱讀更多細節',
    );
    await expect(
      page.getByRole('region', { name: 'Follow up with @Claude' }).locator('.side-follow-up-msg.agent .side-follow-up-msg-foot .msg-meta'),
    ).toContainText(/\$\d+\.\d{3}/);
  });

  test('adapts across narrow phone (320px), phone (390px), tablet (768px), and desktop (1280px) without horizontal overflow', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Responsive side follow-up');
    await send(page, 'Explain retry backoff clearly');
    const reply = await finishedReply(page, 'Claude');
    await settled(relay, id);

    // Create a selection follow-up first at desktop width.
    await selectTextIn(reply.locator('.markdown').first(), 'retry backoff');
    await page.locator('.selection-follow-up-trigger').click();
    const panel = page.getByRole('region', { name: 'Follow up with @Claude' });
    await panel.locator('textarea').fill('Short explanation?');
    await panel.locator('textarea').press('Enter');
    await expect(panel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toBeHidden();

    for (const [width, height, expectDialog] of [
      [320, 640, true],
      [390, 844, true],
      [768, 1024, true],
      [1280, 800, false],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(reply.locator('mark.side-follow-up-mark')).toBeVisible();
      await reply.locator('mark.side-follow-up-mark').click();
      const openPanel = expectDialog
        ? page.getByRole('dialog', { name: 'Follow up with @Claude' })
        : page.getByRole('region', { name: 'Follow up with @Claude' });
      await expect(openPanel).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow, `no horizontal overflow at ${width}x${height}`).toBe(false);
      await openPanel.getByRole('button', { name: 'Close' }).click();
      await expect(openPanel).toBeHidden();
    }
  });

  test('renders native generated image, audio, and video inline, carries over target reply thinking steps, fits 320px without overflow, and inlines images on share pages', async ({
    page,
    context,
    relay,
  }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Grok', provider: 'grok' },
        { name: 'Codex', provider: 'codex' },
      ],
      { mode: 'roundtable' },
      'Side media and thinking',
    );
    await send(page, 'Analyze the layout e2e:think e2e:tool');
    await finishedReply(page, 'Grok');
    await finishedReply(page, 'Codex');
    await settled(relay, id);

    // 1. Open private side follow-up on Grok's reply (which has thinking + tool steps).
    const grokReply = replies(page, 'Grok').first();
    await grokReply.getByRole('button', { name: 'Ask @Grok a follow-up question', exact: true }).click();
    const grokPanel = page.getByRole('region', { name: 'Follow up with @Grok' });
    await expect(grokPanel).toBeVisible();
    await expect(grokPanel.locator('.side-follow-up-steps-note')).toContainText(/Includes this reply’s thinking process/);
    expect(await composerRowOffset(page, '.side-follow-up-input-row')).toBeLessThanOrEqual(1);
    await grokPanel.locator('textarea').fill('Single line');
    expect(await composerRowOffset(page, '.side-follow-up-input-row')).toBeLessThanOrEqual(1);

    const logBefore = relay.fakeLog().length;
    await grokPanel.locator('textarea').fill('Show private assets e2e:imagegen e2e:audiogen e2e:videogen');
    await grokPanel.locator('textarea').press('Enter');

    const agentMsg = grokPanel.locator('.side-follow-up-msg.agent').first();
    await expect(agentMsg).toBeVisible();
    await expect(agentMsg.locator('.typing')).toHaveCount(0);

    // Thinking + tool steps from the target reply were carried into Grok's side follow-up prompt.
    const sideEntries = relay.fakeLog().slice(logBefore);
    expect(sideEntries.some((entry) => JSON.stringify(entry).includes('<target_reply_steps>'))).toBe(true);

    // Generated image renders inline via the isolated side follow-up /media route.
    const img = agentMsg.locator('img.chat-media').first();
    await expect(img).toBeVisible();
    await img.scrollIntoViewIfNeeded();
    const imgSrc = await img.getAttribute('src');
    expect(imgSrc).toMatch(
      /\/api\/conversations\/[^/]+\/side-follow-ups\/[^/]+\/messages\/[^/]+\/media\?path=generated-[a-f0-9]{16}\.png$/,
    );
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);

    // Generated WAV audio renders with inline controls and 200 audio/wav response.
    const audio = agentMsg.locator('audio.chat-audio').first();
    await expect(audio).toBeVisible();
    const audioSrc = await audio.getAttribute('src');
    expect(audioSrc).toMatch(/\/side-follow-ups\/[^/]+\/messages\/[^/]+\/media\?path=generated-[a-f0-9]{16}\.wav$/);
    const audioRes = await page.request.get(new URL(audioSrc!, page.url()).href);
    expect(audioRes.status()).toBe(200);
    expect(audioRes.headers()['content-type']).toBe('audio/wav');

    // Generated WebM video renders playable inline with videoWidth > 0 and byte-range support.
    const video = agentMsg.locator('video.chat-media').first();
    await expect(video).toBeVisible();
    await video.scrollIntoViewIfNeeded();
    const videoSrc = await video.getAttribute('src');
    expect(videoSrc).toMatch(/\/side-follow-ups\/[^/]+\/messages\/[^/]+\/media\?path=generated-[a-f0-9]{16}\.webm$/);
    const videoRes = await page.request.get(new URL(videoSrc!, page.url()).href);
    expect(videoRes.status()).toBe(200);
    expect(videoRes.headers()['content-type']).toBe('video/webm');
    expect(videoRes.headers()['accept-ranges']).toBe('bytes');
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBeGreaterThan(0);

    // Desktop 1280px has zero horizontal overflow.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Narrow 320px phone viewport also fits with zero horizontal overflow inside the full-screen side dialog.
    await page.setViewportSize({ width: 320, height: 568 });
    const narrowDialog = page.getByRole('dialog', { name: 'Follow up with @Grok' });
    await expect(narrowDialog).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await narrowDialog.locator('.side-follow-up-messages').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    // Restore desktop viewport and also verify Codex native ImageGeneration inside a side follow-up.
    await page.setViewportSize({ width: 1280, height: 800 });
    await grokPanel.getByRole('button', { name: 'Close' }).click();
    await expect(grokPanel).toBeHidden();

    const codexReply = replies(page, 'Codex').first();
    await codexReply.getByRole('button', { name: 'Ask @Codex a follow-up question', exact: true }).click();
    const codexPanel = page.getByRole('region', { name: 'Follow up with @Codex' });
    await expect(codexPanel).toBeVisible();
    await codexPanel.locator('textarea').fill('Generate a diagram e2e:imagegen');
    await codexPanel.locator('textarea').press('Enter');
    const codexImg = codexPanel.locator('.side-follow-up-msg.agent img.chat-media').first();
    await expect(codexImg).toBeVisible();
    await expect.poll(() => codexImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await codexPanel.getByRole('button', { name: 'Close' }).click();

    // Shared page inlines the side follow-up generated image as a data URL and shows audio/video placeholders.
    await chooseChatAction(page, 'Share');
    const dialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const link = await dialog.locator('.share-link-row input').inputValue();
    await dialog.getByRole('button', { name: 'Close' }).click();

    const { page: shareTab, frame } = await openShared(context, fakeGithub(relay), link);
    await frame.getByRole('link', { name: 'View follow-up history with @Grok (1)' }).click();
    const sharedPanel = frame.locator('.share-side-follow-up:target');
    await expect(sharedPanel).toBeVisible();
    const sharedImg = sharedPanel.locator('img.chat-media').first();
    await expect(sharedImg).toBeVisible();
    expect(await sharedImg.getAttribute('src')).toMatch(/^data:image\/(webp|jpeg);base64,/);
    expect(await sharedPanel.locator('.media-missing').count()).toBeGreaterThanOrEqual(2);
    await shareTab.close();
  });
});

test.describe('private side follow-ups on a touch phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });
  test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

  test('fits the screen in Traditional Chinese with 44px touch targets for history pill, selection trigger, and dialog controls', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, '手機側邊追問');
    await page.locator('.composer-row textarea').fill('說明重試退避機制 retry backoff 的原因');
    await page.getByRole('button', { name: '送出' }).tap();
    await expect(page.locator('.msg-user').filter({ hasText: '說明重試退避機制 retry backoff 的原因' })).toBeVisible();
    const reply = await finishedReply(page, 'Claude');
    await settled(relay, id);

    // Whole-reply button opens full-screen modal dialog on touch phone.
    await reply.getByRole('button', { name: '追問 @Claude', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: '私下追問 @Claude' });
    await expect(dialog).toBeVisible();
    const paneOverflow = await page.evaluate(() => {
      const msgs = document.querySelector<HTMLElement>('.side-follow-up-panel .side-follow-up-messages')!;
      return {
        doc: document.documentElement.scrollWidth - window.innerWidth,
        messages: msgs.scrollWidth - msgs.clientWidth,
        messagesOverflowX: getComputedStyle(msgs).overflowX,
      };
    });
    expect(paneOverflow.doc).toBeLessThanOrEqual(1);
    expect(paneOverflow.messages).toBeLessThanOrEqual(1);
    expect(paneOverflow.messagesOverflowX).toBe('hidden');

    const closeBtn = dialog.getByRole('button', { name: '關閉' });
    const closeMetrics = await closeBtn.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const after = getComputedStyle(el, '::after');
      return { width: rect.width, height: rect.height, afterHeight: parseFloat(after.height) || 0 };
    });
    expect(closeMetrics.height).toBeLessThanOrEqual(30);
    expect(closeMetrics.width).toBeGreaterThanOrEqual(44);
    expect(closeMetrics.afterHeight).toBeGreaterThanOrEqual(44);
    expect((await dialog.locator('.attach-button').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await dialog.locator('.mic-button').boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await dialog.locator('textarea').fill('這段重點是什麼？');
    const sendBtn = dialog.getByRole('button', { name: '送出' });
    expect((await sendBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await sendBtn.tap();
    await expect(dialog.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(dialog.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await expect(dialog.locator('.side-follow-up-msg.agent .side-follow-up-msg-foot .msg-meta')).toContainText(/\$\d+\.\d{3}/);

    // Edit & resend works on touch with >= 44px targets and zero horizontal overflow.
    const editBtn = dialog.locator('.side-follow-up-msg.user').first().getByRole('button', { name: '編輯', exact: true });
    await expect(editBtn).toBeVisible();
    await editBtn.tap();
    const touchEditBox = dialog.locator('.side-follow-up-edit-box');
    await expect(touchEditBox).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await touchEditBox.getByRole('button', { name: '取消' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await touchEditBox.getByRole('button', { name: '傳送' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await touchEditBox.locator('textarea').fill('這段重點與費用是多少？');
    await touchEditBox.getByRole('button', { name: '傳送' }).tap();
    await expect(touchEditBox).toBeHidden();
    await expect(dialog.locator('.side-follow-up-msg.user')).toContainText('這段重點與費用是多少？');
    await expect(dialog.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await closeBtn.tap();
    await expect(dialog).toBeHidden();

    // Changed history button has a >= 44px touch hit target (via ::after reach) and reopens history.
    const historyBtn = reply.getByRole('button', { name: '查看與 @Claude 的追問紀錄（1 次）' });
    await expect(historyBtn).toBeVisible();
    const historyHitHeight = await historyBtn.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const after = getComputedStyle(el, '::after');
      const top = Math.abs(parseFloat(after.top) || 0);
      const bottom = Math.abs(parseFloat(after.bottom) || 0);
      return rect.height + top + bottom;
    });
    expect(historyHitHeight).toBeGreaterThanOrEqual(44);
    await historyBtn.tap();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.side-follow-up-msg.user')).toContainText('這段重點與費用是多少？');
    await closeBtn.tap();

    // Selection trigger on touch is >= 44px tall and creates a colored highlight.
    await selectTextIn(reply.locator('.markdown').first(), 'retry backoff');
    const trigger = page.locator('.selection-follow-up-trigger');
    await expect(trigger).toBeVisible();
    expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await trigger.tap();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.side-follow-up-quote')).toContainText('retry backoff');
    await dialog.locator('textarea').fill('為什麼要退避？');
    await dialog.getByRole('button', { name: '送出' }).tap();
    await expect(dialog.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(dialog.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await closeBtn.tap();
    await expect(reply.locator('mark.side-follow-up-mark')).toHaveText('retry backoff');
  });
});
