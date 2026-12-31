**English** | [繁體中文](paddle-licensing.zh-TW.md)

# Paddle Billing & Licensing (Free / Pro Monthly / Pro Perpetual)

## Overview

Harness Relay offers three tiers powered by **Paddle Billing** (Merchant of Record) and a lightweight **Cloudflare Worker + D1** licensing service (`licensing/`):

| Tier | Price | Entitlements |
| --- | --- | --- |
| **Free** | US$0 | Full multi-AI collaboration, up to **1 project**, **3 team members** per conversation, **3 automations**, and **3 meeting notes**. |
| **Pro Monthly** | US$9.99 / month | Unlimited projects, team members (up to server/runtime caps), automations, and meeting notes. Cancel anytime via Paddle Customer Portal. Includes a **14-day offline grace period** and up to **3 active devices**. |
| **Pro Perpetual** | US$79.99 one-time | Unlimited quotas on any version released on or before `updatesUntil` (purchase date + 1 year). Works **offline forever** via Ed25519 signature verification; up to **3 active devices**. Optional 1-year update extensions available after expiry. |

## Cryptographic License Token (`hr1`)

The licensing worker signs compact Ed25519 entitlement tokens:

```text
hr1.<base64url(payloadJson)>.<base64url(ed25519Signature)>
```

- **Secret storage**: The raw license key and signed token are stored only in `SecretStore` (`@napi-rs/keyring` or AES-256-GCM encrypted `secrets` table). Neither is returned to the client (`GET /api/license` exposes only `keyHint`, plan, status, dates, devices, and quota usage).
- **Perpetual fallback**: Harness Relay release versions are date-stamped (`YYYY-MM-DD`, `scripts/release.ts`, embedded as `__RELAY_VERSION__`). A `pro_perpetual` token embeds `updatesUntil` (`YYYY-MM-DD`). Any build where `buildDate <= updatesUntil` unlocks Pro offline indefinitely. If a user upgrades to a build where `buildDate > updatesUntil`, the app gracefully degrades to Free (all existing data remains readable/deletable) and prompts them to either stay on/roll back to a covered build or extend updates.
- **Desktop updater guard (`desktop/src/update.ts`)**: The server notifies the Electron main process of `updatesUntil` over `ServerToDesktop` (`license-updates-until`). When a newer GitHub release is past `updatesUntil`, the updater suppresses the one-click upgrade offer and reports `updateBlockedByLicense` so perpetual users never accidentally downgrade their Pro build.

## Single Enforcement Rule & Entry-Point Matrix

All quota enforcement goes through a single pure decision rule, `checkQuota()` in `src/shared/licensing.ts`, wrapped by `LicenseService.assertQuota()` and `LicenseService.effectiveMaxTeamAgents()` in `src/server/licensing.ts`. Violations return HTTP `402` with `code: 'LICENSE_QUOTA_EXCEEDED'`.

**Graceful degradation rule**: Downgrading from Pro to Free never locks, deletes, or hides existing projects, conversations, automations, or meeting notes. Users can always read, edit existing items without increasing past Free caps, shrink teams, or delete items.

| Resource | Free Cap | Entry Point | Behavior in Free | Behavior in Pro |
| --- | --- | --- | --- | --- |
| **Projects** | 1 | `PUT /api/groups/:id/task` (`task: true` on non-project group) | Allow if `projects < 1`; else `402 LICENSE_QUOTA_EXCEEDED` (nothing saved) | Allowed |
| **Projects** | 1 | `PUT /api/groups/:id/task` (updating existing project or `task: false`) | Always allowed (graceful edit/demote) | Allowed |
| **Projects** | 1 | `DELETE /api/groups/:id` | Always allowed (frees slot) | Allowed |
| **Team members** | 3 | `POST /api/conversations` (`agents`) | Allow if `agents.length <= 3`; else `402 LICENSE_QUOTA_EXCEEDED` (no chat or folder created) | Up to `maxTeamAgents` |
| **Team members** | 3 | `PATCH /api/conversations/:id` (`agents`) | Allow if `agents.length <= 3` OR `agents.length <= conv.agents.length` (edit/shrink pre-existing team); else `402 LICENSE_QUOTA_EXCEEDED` | Up to `maxTeamAgents` |
| **Team members** | 3 | `POST /api/presets` (`agents`) | Allow if `agents.length <= 3` OR `agents.length <= existingPreset.agents.length`; else `402 LICENSE_QUOTA_EXCEEDED` | Up to `maxTeamAgents` |
| **Team members** | 3 | `Orchestrator` Auto Team (`planner.ts`, team revision) | `maxTeamAgents` and `maxAutoTeamAgents` clamped to `<= 3` | Up to configured limits |
| **Automations** | 3 | `POST /api/schedules` | Allow if `automations < 3`; else `402 LICENSE_QUOTA_EXCEEDED` (no conversation/schedule created) | Allowed |
| **Automations** | 3 | `PUT /api/conversations/:id/schedule` | If `!conv.schedule`, allow if `automations < 3`; else `402`. Editing existing schedule always allowed. | Allowed |
| **Automations** | 3 | `POST /api/conversations/:id/messages/:messageId/schedule` (`action: 'create'`) | Same `saveSchedule()` gate (`402` if new & `automations >= 3`) | Allowed |
| **Automations** | 3 | `DELETE /api/conversations/:id/schedule` | Always allowed (frees slot) | Allowed |
| **Meeting notes** | 3 | `POST /api/conversations/:id/meeting` | If `!meetings.hasMeeting(id)`, allow if `meetings < 3`; else `402 LICENSE_QUOTA_EXCEEDED` | Allowed |
| **Meeting notes** | 3 | `POST /api/conversations/:id/meeting/start` | If `!meetings.hasMeeting(id)`, allow if `meetings < 3`; else `402 LICENSE_QUOTA_EXCEEDED` | Allowed |
| **Meeting notes** | 3 | `PATCH` / `pause` / `stop` / `summarize` / `DELETE` existing meeting | Always allowed (frees slot on delete) | Allowed |

## Cloudflare Licensing Worker (`licensing/`)

Deployed to `https://license.harnessrelay.app` with Cloudflare D1 (`DB`):

- `POST /webhooks/paddle`: Verifies `Paddle-Signature` (`ts=<unix>;h1=<hmac-sha256>`) in constant time with replay window check, records `event_id` idempotently in `paddle_events`, provisions or updates `pro_monthly` / `pro_perpetual` licenses, extends `updates_until` on 1-year update extension purchases, and revokes on approved refunds.
- `POST /v1/checkout/claim`: Allows the checkout confirmation page (`site/pricing/`) to display a newly provisioned key immediately after `transaction.completed` once the buyer's email matches the transaction.
- `POST /v1/licenses/activate`: Verifies `licenseKey` hash, enforces `max_devices = 3`, records device activation, and returns an Ed25519-signed `hr1` token.
- `POST /v1/licenses/refresh`: Re-signs a fresh `hr1` lease (14-day validity for Monthly; permanent with latest `updatesUntil` for Perpetual).
- `POST /v1/licenses/deactivate`: Revokes a device activation to free up a slot.
- `POST /v1/billing/portal`: Creates a Paddle Customer Portal session so Monthly subscribers can cancel anytime, update payment methods, or download invoices.

## Security & Privacy Notes

- License keys are hashed with SHA-256 in D1 (`license_key_hash`) and never returned in `GET /api/license`.
- Webhook signatures are checked in constant time against raw request bytes before JSON parsing.
- Offline tests and CI never make network calls; unit tests pass an injected `fetch` or mock worker.
