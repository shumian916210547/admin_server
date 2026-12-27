BEGIN;
CREATE TABLE IF NOT EXISTS admin_workspace.access_case (
  id uuid PRIMARY KEY, company_id text NOT NULL, person text NOT NULL, page_id text NOT NULL, class_name text NOT NULL,
  capability text NOT NULL CHECK(capability IN ('insert','edit','remove')), requested boolean NOT NULL,
  reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 300),
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','accepted','denied','cancelled','verified','stopped')),
  decision text, reviewer text, decided_at timestamptz, verified_by text, final_note text, finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(reviewer IS NULL OR reviewer<>person), CHECK(verified_by IS NULL OR verified_by<>person)
);
CREATE UNIQUE INDEX IF NOT EXISTS access_one_open ON admin_workspace.access_case(company_id,person,page_id,capability) WHERE state IN ('open','accepted');
CREATE INDEX IF NOT EXISTS access_company ON admin_workspace.access_case(company_id,created_at DESC);
CREATE INDEX IF NOT EXISTS access_owner ON admin_workspace.access_case(company_id,person,created_at DESC);
CREATE TABLE IF NOT EXISTS admin_workspace.certification (
  id uuid PRIMARY KEY, company_id text NOT NULL, person text NOT NULL, page_id text NOT NULL, class_name text NOT NULL,
  reviewer text NOT NULL CHECK(reviewer<>person), created_at timestamptz NOT NULL DEFAULT now(), due_at timestamptz NOT NULL,
  reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 300),
  decision text NOT NULL CHECK(decision IN ('retain','adjust')), captured jsonb NOT NULL CHECK(jsonb_typeof(captured)='object')
);
CREATE INDEX IF NOT EXISTS certification_company ON admin_workspace.certification(company_id,created_at DESC);
CREATE INDEX IF NOT EXISTS certification_person ON admin_workspace.certification(company_id,person,page_id,created_at DESC);
REVOKE ALL ON admin_workspace.access_case,admin_workspace.certification FROM PUBLIC;
COMMIT;
