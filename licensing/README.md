# Harness Relay Licensing Worker (`license.harnessrelay.app`)

Cloudflare Worker + D1 service connecting **Paddle Billing** webhooks to Harness Relay's Ed25519 offline/lease licensing system.

## 1. Generate an Ed25519 Signing Keypair

```bash
node -e '
const { generateKeyPairSync } = require("node:crypto");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
console.log("PUBLIC_SPKI_B64=", publicKey.export({ type: "spki", format: "der" }).toString("base64"));
console.log("PRIVATE_PKCS8_B64=", privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
'
```

- Put `PUBLIC_SPKI_B64` into `DEFAULT_LICENSE_PUBLIC_KEY_SPKI` in `src/server/licensing.ts` (or set `RELAY_LICENSE_PUBLIC_KEY` at runtime).
- Store `PRIVATE_PKCS8_B64` as a Wrangler secret (never commit it).

## 2. Create the D1 Database & Apply Schema

```bash
npx wrangler d1 create harness-relay-licensing
npx wrangler d1 execute harness-relay-licensing --remote --file=licensing/schema.sql --config licensing/wrangler.toml
```

## 3. Configure Paddle Billing Catalog & Secrets

In the **Paddle Billing Dashboard**:
1. Create one Product: **Harness Relay Pro**.
2. Add two Prices under it:
   - **Pro Monthly**: US$9.99 / month (Recurring, monthly).
   - **Pro Perpetual**: US$79.99 (One-time, `billing_cycle: null`).
   - *(Optional)* **1-Year Updates Extension**: One-time price for extending perpetual `updates_until` by +1 year.
3. Add a Webhook Notification Destination pointing to `https://license.harnessrelay.app/webhooks/paddle` subscribed to:
   - `transaction.completed`
   - `subscription.created`, `subscription.activated`, `subscription.updated`, `subscription.canceled`, `subscription.past_due`, `subscription.paused`
   - `adjustment.created`, `adjustment.updated`

Set the Wrangler secrets:

```bash
npx wrangler secret put PADDLE_WEBHOOK_SECRET --config licensing/wrangler.toml
# Used for Paddle Customer Portal sessions and resolving customer email via GET /customers/{id} when webhooks omit inline email:
npx wrangler secret put PADDLE_API_KEY --config licensing/wrangler.toml
npx wrangler secret put LICENSE_SIGNING_PRIVATE_KEY_PKCS8 --config licensing/wrangler.toml
npx wrangler secret put PADDLE_PRICE_PRO_MONTHLY --config licensing/wrangler.toml
npx wrangler secret put PADDLE_PRICE_PRO_PERPETUAL --config licensing/wrangler.toml
# Optional:
npx wrangler secret put PADDLE_PRICE_UPDATES_EXTEND --config licensing/wrangler.toml
npx wrangler secret put EMAIL_WEBHOOK_URL --config licensing/wrangler.toml
npx wrangler secret put EMAIL_WEBHOOK_SECRET --config licensing/wrangler.toml
```

## 4. Deploy

```bash
npx wrangler deploy --config licensing/wrangler.toml
```
