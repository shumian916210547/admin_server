BEGIN;
CREATE TABLE IF NOT EXISTS admin_workspace.policy_history (
  company_id text NOT NULL, class_name text NOT NULL,
  revision integer NOT NULL CHECK(revision>0), rules jsonb NOT NULL CHECK(jsonb_typeof(rules)='array'),
  fields jsonb, actor text, source text NOT NULL CHECK(source IN ('legacy','editor','import','restore')),
  restored_from integer, changed_at timestamptz NOT NULL,
  PRIMARY KEY (company_id,class_name,revision)
);
REVOKE ALL ON admin_workspace.policy_history FROM PUBLIC;
INSERT INTO admin_workspace.policy_history(company_id,class_name,revision,rules,changed_at,source)
SELECT company_id,class_name,revision,rules,changed_at,'legacy' FROM admin_workspace.quality_policy
ON CONFLICT DO NOTHING;
COMMIT;
