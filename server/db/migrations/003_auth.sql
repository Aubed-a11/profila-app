-- 003_auth : mot de passe des comptes et sessions de connexion.
-- Idempotent : IF NOT EXISTS partout.
--
-- password_hash : empreinte scrypt (jamais le mot de passe). NULL pour les comptes
-- créés par script tant qu'aucun mot de passe n'a été défini (user:set-password).
-- sessions : seule l'empreinte SHA-256 du jeton est stockée ; le jeton lui-même
-- n'existe que dans le cookie HttpOnly du navigateur.

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
