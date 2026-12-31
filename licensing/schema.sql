-- Harness Relay Licensing D1 schema (Cloudflare D1 / SQLite).
-- Apply with:
--   npx wrangler d1 execute harness-relay-licensing --remote --file=licensing/schema.sql --config licensing/wrangler.toml

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  license_key_hash TEXT NOT NULL UNIQUE,
  key_hint TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('pro_monthly', 'pro_perpetual')),
  status TEXT NOT NULL CHECK (status IN ('active', 'canceled', 'past_due', 'revoked')),
  paddle_customer_id TEXT,
  paddle_subscription_id TEXT UNIQUE,
  paddle_transaction_id TEXT UNIQUE,
  email_hash TEXT,
  email_hint TEXT,
  period_end_at INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  updates_until TEXT,
  max_devices INTEGER NOT NULL DEFAULT 3,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_licenses_customer ON licenses(paddle_customer_id);
CREATE INDEX IF NOT EXISTS idx_licenses_email_hash ON licenses(email_hash);

CREATE TABLE IF NOT EXISTS activations (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  activated_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (license_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_activations_active ON activations(license_id, revoked_at);

CREATE TABLE IF NOT EXISTS paddle_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  processed_at INTEGER NOT NULL
);

-- Short-lived one-time claim records so the pricing checkout success page can reveal a newly minted
-- license key immediately after `transaction.completed`. Cleared upon claim or after 30 minutes.
CREATE TABLE IF NOT EXISTS checkout_claims (
  transaction_id TEXT PRIMARY KEY,
  email_hash TEXT NOT NULL,
  license_key TEXT,
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER
);
