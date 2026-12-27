BEGIN;
CREATE TABLE IF NOT EXISTS admin_workspace.quality_policy (
  company_id text NOT NULL, class_name text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0), rules jsonb NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(company_id,class_name), CHECK (jsonb_typeof(rules) = 'array')
);
CREATE TABLE IF NOT EXISTS admin_workspace.intake (
  id uuid PRIMARY KEY, company_id text NOT NULL, user_id text NOT NULL, class_name text NOT NULL,
  fingerprint text NOT NULL, quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  state text NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','processing','committed','uncertain')),
  created_at timestamptz NOT NULL DEFAULT now(), changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intake_owner ON admin_workspace.intake(company_id,user_id,class_name,created_at DESC);
CREATE INDEX IF NOT EXISTS intake_ready ON admin_workspace.intake(created_at) WHERE state='ready';
REVOKE ALL ON admin_workspace.quality_policy,admin_workspace.intake FROM PUBLIC;
COMMIT;
