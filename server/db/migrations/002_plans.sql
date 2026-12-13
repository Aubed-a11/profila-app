-- 002_plans : quotas hebdomadaires par plan, et users.plan devient une clé étrangère.
-- Idempotent : IF NOT EXISTS, ON CONFLICT DO NOTHING et contrainte ajoutée une seule fois.

CREATE TABLE IF NOT EXISTS plans (
  code                 TEXT PRIMARY KEY,
  weekly_token_quota   INT NOT NULL,
  weekly_request_quota INT NOT NULL
);

INSERT INTO plans (code, weekly_token_quota, weekly_request_quota) VALUES
  ('free', 50000, 30),
  ('pro', 500000, 300)
ON CONFLICT (code) DO NOTHING;

-- Un utilisateur créé avant cette migration avec un plan inconnu repasse en « free »,
-- sinon la contrainte ne pourrait pas être ajoutée.
UPDATE users SET plan = 'free' WHERE plan NOT IN (SELECT code FROM plans);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_plan_fkey') THEN
    ALTER TABLE users
      ADD CONSTRAINT users_plan_fkey FOREIGN KEY (plan) REFERENCES plans(code) ON UPDATE CASCADE;
  END IF;
END
$$;
