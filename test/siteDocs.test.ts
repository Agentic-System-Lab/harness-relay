import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARNESS_RELAY_URL } from '../src/web/share';
import { SITE_DOCS, siteDocUrl } from '../src/web/siteDocs';

describe("the app's links to the website's docs", () => {
  it('lead to a section the page has, in each language', () => {
    for (const doc of Object.keys(SITE_DOCS) as (keyof typeof SITE_DOCS)[]) {
      for (const lang of ['en', 'zh-TW'] as const) {
        const url = new URL(siteDocUrl(lang, doc));
        expect(url.href.startsWith(HARNESS_RELAY_URL), url.href).toBe(true);
        const path = url.pathname.slice(new URL(HARNESS_RELAY_URL).pathname.length);
        expect(path.startsWith(lang === 'zh-TW' ? 'zh-TW/docs/' : 'docs/'), url.href).toBe(true);
        const page = readFileSync(join('site', path, 'index.html'), 'utf8');
        expect(page, url.href).toContain(`id="${url.hash.slice(1)}"`);
      }
    }
  });

  it('send Settings → Advanced → Publish to the cloud and Voice input to their guides', () => {
    expect(siteDocUrl('en', 'renderSetup')).toBe(`${HARNESS_RELAY_URL}docs/conversations/#render-setup`);
    expect(siteDocUrl('zh-TW', 'neonSetup')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/conversations/#neon-setup`);
    expect(siteDocUrl('en', 'voiceSetup')).toBe(`${HARNESS_RELAY_URL}docs/tools/#voice-setup`);
    expect(siteDocUrl('zh-TW', 'voiceSetup')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/tools/#voice-setup`);
    expect(siteDocUrl('en', 'projectGoal')).toBe(`${HARNESS_RELAY_URL}docs/projects/#goal-examples`);
    expect(siteDocUrl('zh-TW', 'projectGoal')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/projects/#goal-examples`);
    expect(siteDocUrl('en', 'externalBotHttpsSetup')).toBe(`${HARNESS_RELAY_URL}docs/external-bots/#external-bots-https`);
    expect(siteDocUrl('zh-TW', 'externalBotHttpsSetup')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/external-bots/#external-bots-https`);
    expect(siteDocUrl('en', 'externalBotWebhookSetup')).toBe(`${HARNESS_RELAY_URL}docs/external-bots/#external-bots-webhook`);
    expect(siteDocUrl('zh-TW', 'externalBotWebhookSetup')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/external-bots/#external-bots-webhook`);
    expect(siteDocUrl('en', 'externalBotClaudeDuet')).toBe(`${HARNESS_RELAY_URL}docs/external-bots/#platform-claude-duet`);
    expect(siteDocUrl('zh-TW', 'externalBotClaudeDuet')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/external-bots/#platform-claude-duet`);
    expect(siteDocUrl('en', 'externalBotGrokBot')).toBe(`${HARNESS_RELAY_URL}docs/external-bots/#platform-grok-bot`);
    expect(siteDocUrl('zh-TW', 'externalBotGrokBot')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/external-bots/#platform-grok-bot`);
    expect(siteDocUrl('en', 'externalBotOpenaiDot')).toBe(`${HARNESS_RELAY_URL}docs/external-bots/#platform-openai-dot`);
    expect(siteDocUrl('zh-TW', 'externalBotOpenaiDot')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/external-bots/#platform-openai-dot`);
    expect(siteDocUrl('en', 'externalBotMetaMuse')).toBe(`${HARNESS_RELAY_URL}docs/external-bots/#platform-meta-muse`);
    expect(siteDocUrl('zh-TW', 'externalBotMetaMuse')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/external-bots/#platform-meta-muse`);
    expect(siteDocUrl('en', 'remotePreview')).toBe(`${HARNESS_RELAY_URL}docs/phone/#app-previews`);
    expect(siteDocUrl('zh-TW', 'remotePreview')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/phone/#app-previews`);
    expect(siteDocUrl('en', 'aiCollaboration')).toBe(`${HARNESS_RELAY_URL}docs/ai-collaboration/#mindset-shift`);
    expect(siteDocUrl('zh-TW', 'aiCollaboration')).toBe(`${HARNESS_RELAY_URL}zh-TW/docs/ai-collaboration/#mindset-shift`);
  });
});
