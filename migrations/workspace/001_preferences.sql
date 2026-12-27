BEGIN;
CREATE SCHEMA IF NOT EXISTS admin_workspace;
REVOKE ALL ON SCHEMA admin_workspace FROM PUBLIC;
CREATE TABLE IF NOT EXISTS admin_workspace.preferences (
  company_id text NOT NULL,
  user_id text NOT NULL,
  scope text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 131072),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, scope)
);
REVOKE ALL ON admin_workspace.preferences FROM PUBLIC;
COMMIT;
