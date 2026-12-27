BEGIN;
CREATE TABLE IF NOT EXISTS admin_workspace.thread_policy (
  company_id text NOT NULL, class_name text NOT NULL, enabled boolean NOT NULL DEFAULT false,
  revision integer NOT NULL CHECK(revision>0), actor text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(company_id,class_name)
);
CREATE TABLE IF NOT EXISTS admin_workspace.record_thread (
  company_id text NOT NULL, class_name text NOT NULL, row_id text NOT NULL, org_key text NOT NULL,
  revision integer NOT NULL CHECK(revision>0), closed boolean NOT NULL DEFAULT false,
  changed_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  posts jsonb NOT NULL CHECK(jsonb_typeof(posts)='array' AND jsonb_array_length(posts)<=100 AND octet_length(posts::text)<=262144),
  PRIMARY KEY(company_id,class_name,row_id,org_key),
  FOREIGN KEY(company_id,class_name) REFERENCES admin_workspace.thread_policy(company_id,class_name)
);
REVOKE ALL ON admin_workspace.thread_policy,admin_workspace.record_thread FROM PUBLIC;
COMMIT;
