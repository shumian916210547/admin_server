BEGIN;
CREATE TABLE IF NOT EXISTS admin_workspace.role_view (
  id uuid PRIMARY KEY, company_id text NOT NULL, class_name text NOT NULL,
  role_id text NOT NULL, author text NOT NULL, label text NOT NULL CHECK(char_length(label) BETWEEN 1 AND 36),
  content jsonb NOT NULL CHECK(jsonb_typeof(content)='object' AND octet_length(content::text) <= 24576),
  created_at timestamptz NOT NULL DEFAULT now(), valid_until timestamptz NOT NULL, withdrawn_at timestamptz
);
CREATE INDEX IF NOT EXISTS role_view_target ON admin_workspace.role_view(company_id,class_name,role_id,created_at DESC) WHERE withdrawn_at IS NULL;
CREATE INDEX IF NOT EXISTS role_view_company ON admin_workspace.role_view(company_id,class_name,created_at DESC);
REVOKE ALL ON admin_workspace.role_view FROM PUBLIC;
COMMIT;
