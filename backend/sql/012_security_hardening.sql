-- Migration 012: Security hardening (hashed OTP attempt counters, verified email change, unique inventory names)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reset_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_email TEXT,
  ADD COLUMN IF NOT EXISTS pending_email_code TEXT,
  ADD COLUMN IF NOT EXISTS pending_email_expires_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS pending_email_attempts INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_items_name_lower_unique
  ON inventory_items (LOWER(btrim(name)));
