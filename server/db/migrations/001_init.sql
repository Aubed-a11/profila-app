-- 001_init : utilisateurs, préférences et consommation de tokens.
-- Idempotent : peut être rejoué sans erreur (IF NOT EXISTS partout).
-- gen_random_uuid() est intégré à PostgreSQL depuis la version 13.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email        TEXT UNIQUE NOT NULL,
  display_name TEXT,
  plan         TEXT NOT NULL DEFAULT 'free',
  created_at   TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  template   TEXT,
  font       TEXT,
  color      TEXT,
  language   TEXT DEFAULT 'fr',
  ai_model   TEXT,
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS token_usage (
  id            BIGSERIAL PRIMARY KEY,
  user_id       UUID REFERENCES users(id) ON DELETE CASCADE,
  feature       TEXT NOT NULL,
  model         TEXT NOT NULL,
  prompt_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS token_usage_user_created_idx ON token_usage (user_id, created_at);
