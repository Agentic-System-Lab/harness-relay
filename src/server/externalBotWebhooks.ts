import { createHmac } from 'node:crypto';
import { EXTERNAL_BOT_LIMITS, externalBotWebhookAllowed, normalizeExternalBotWebhookUrl } from '../shared/externalBots';
import type { ExternalBotsSettings } from '../shared/types';
import { checkedAddresses, pinnedSend, SYSTEM_NET, type McpNet } from './oauth/net';
import { redactSecrets } from './redact';
import type { ExternalBotsStore } from './externalBotsStore';

/*
 * Outbound signed HTTPS webhook delivery for External Bots (e.g. Grok Bot Webhook Triggers).
 *
 * Security invariants:
 * - Enforces `externalBotWebhookAllowed()` (mirrors `bend/external_bots.bend`).
 * - HTTPS only, no URL credentials, SSRF-checked and DNS-pinned via `checkedAddresses()` + `pinnedSend()`
 *   from `src/server/oauth/net.ts` (never follows redirects, never reaches loopback/private/link-local IPs).
 * - Signs every body with HMAC-SHA256 using the client's secret from `SecretStore`.
 * - Redacts all free-text fields via `redactSecrets()` before leaving the machine.
 * - Respects `quietWhenBrowserActive`: suppresses non-urgent events when a Harness Relay browser tab is in front.
 */

export type ExternalBotWebhookEventKind = 'task.done' | 'task.needs_user' | 'task.error' | 'task.budget_exceeded' | 'webhook.test';

export interface ExternalBotWebhookEvent {
  event: ExternalBotWebhookEventKind;
  clientId: string;
  conversationId?: string;
  title?: string;
  status?: string;
  summary?: string;
  urgent: boolean;
  url?: string;
}

export interface WebhookDeliveryResult {
  sent: boolean;
  skippedReason?: string;
  status?: number;
  error?: string;
}

export interface ExternalBotWebhooksDeps {
  store: ExternalBotsStore;
  settings: () => ExternalBotsSettings;
  browserInFront?: () => boolean;
  net?: McpNet;
  now?: () => number;
}

/** Computes `sha256=<hex>` HMAC signature over `<timestamp>.<body>`. */
export function signWebhookPayload(secret: string, timestampSec: number, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestampSec}.${body}`).digest('hex')}`;
}

export class ExternalBotWebhooks {
  private readonly net: McpNet;
  private readonly now: () => number;

  constructor(private readonly deps: ExternalBotWebhooksDeps) {
    this.net = deps.net ?? SYSTEM_NET;
    this.now = deps.now ?? Date.now;
  }

  /** Sends an outbound webhook for `ev` if allowed by policy, SSRF checks, and quiet suppression. */
  async deliver(ev: ExternalBotWebhookEvent, opts: { ignoreQuiet?: boolean } = {}): Promise<WebhookDeliveryResult> {
    const cfg = this.deps.settings();
    const client = this.deps.store.getClient(ev.clientId);
    const rawUrl = client?.webhookUrl;
    const normalized = normalizeExternalBotWebhookUrl(rawUrl);

    let parsed: URL | undefined;
    if (normalized.value) {
      try {
        parsed = new URL(normalized.value);
      } catch {
        parsed = undefined;
      }
    }

    const isHttps = parsed?.protocol === 'https:';
    const hasCreds = Boolean(parsed && (parsed.username || parsed.password));
    const hostOk = Boolean(parsed?.hostname);
    const browserInFront = opts.ignoreQuiet ? false : Boolean(this.deps.browserInFront?.());

    // Pre-DNS gate check (fail closed before doing any network lookup).
    const preAllowed = externalBotWebhookAllowed({
      enabled: cfg.enabled,
      configured: Boolean(client && rawUrl),
      isHttps,
      hostOk,
      isPrivate: false,
      hasCreds,
      urgent: ev.urgent,
      browserInFront,
      quietWhenBrowserActive: cfg.quietWhenBrowserActive,
    });
    if (!preAllowed || !parsed) {
      return {
        sent: false,
        skippedReason: !cfg.enabled ? 'disabled' : browserInFront && !ev.urgent ? 'quiet_browser_active' : 'not_allowed',
      };
    }

    let addresses: string[];
    try {
      addresses = await checkedAddresses(parsed, this.net);
    } catch (err) {
      // DNS resolved to a private/loopback/link-local IP or failed lookup — fail closed.
      externalBotWebhookAllowed({
        enabled: cfg.enabled,
        configured: true,
        isHttps,
        hostOk,
        isPrivate: true,
        hasCreds,
        urgent: ev.urgent,
        browserInFront,
        quietWhenBrowserActive: cfg.quietWhenBrowserActive,
      });
      return { sent: false, error: (err as Error).message };
    }

    const timestampSec = Math.floor(this.now() / 1000);
    const payload = {
      event: ev.event,
      timestamp: timestampSec,
      ...(ev.conversationId ? { conversationId: ev.conversationId } : {}),
      ...(ev.title ? { title: redactSecrets(ev.title).slice(0, 200) } : {}),
      ...(ev.status ? { status: ev.status } : {}),
      ...(ev.summary ? { summary: redactSecrets(ev.summary).slice(0, EXTERNAL_BOT_LIMITS.maxSummaryChars) } : {}),
      ...(ev.url ? { url: ev.url } : {}),
    };
    const body = JSON.stringify(payload);
    const secret = this.deps.store.getWebhookSecret(ev.clientId);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'Harness-Relay-ExternalBots/1.0',
      'x-relay-event': ev.event,
      'x-relay-timestamp': String(timestampSec),
      ...(secret ? { 'x-relay-signature': signWebhookPayload(secret, timestampSec, body) } : {}),
    };

    try {
      const send = this.net.send ?? pinnedSend;
      const res = await send(
        parsed,
        {
          method: 'POST',
          headers,
          body,
          timeoutMs: EXTERNAL_BOT_LIMITS.webhookTimeoutMs,
        },
        addresses,
      );
      await res.body?.cancel().catch(() => undefined);
      if (res.status >= 200 && res.status < 300) return { sent: true, status: res.status };
      return { sent: false, status: res.status, error: `Webhook returned HTTP ${res.status}` };
    } catch (err) {
      return { sent: false, error: (err as Error).message };
    }
  }

  /** Sends a signed test ping to a bot client's configured webhook URL (from Settings UI). */
  test(clientId: string, baseUrl?: string): Promise<WebhookDeliveryResult> {
    return this.deliver(
      {
        event: 'webhook.test',
        clientId,
        title: 'Harness Relay webhook test',
        status: 'ok',
        summary: 'Test event from Harness Relay External Bots.',
        urgent: true,
        ...(baseUrl ? { url: baseUrl } : {}),
      },
      { ignoreQuiet: true },
    );
  }
}
