BEGIN;
CREATE TABLE IF NOT EXISTS admin_workspace.review_policy (
  company_id text NOT NULL, class_name text NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  enabled boolean NOT NULL, hours integer NOT NULL CHECK(hours BETWEEN 1 AND 720),
  PRIMARY KEY(company_id, class_name)
);
CREATE TABLE IF NOT EXISTS admin_workspace.review_request (
  id uuid PRIMARY KEY, company_id text NOT NULL, class_name text NOT NULL, applicant text NOT NULL,
  row_id text NOT NULL, row_version text NOT NULL, reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 320),
  topic text NOT NULL CHECK(topic IN ('accuracy','missing','duplicate','other')),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','returned','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(), deadline timestamptz NOT NULL,
  closed_at timestamptz, closer text, conclusion text CHECK(char_length(conclusion) BETWEEN 1 AND 320),
  CHECK((state='pending') = (closed_at IS NULL)),
  UNIQUE(company_id, class_name, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS review_one_open ON admin_workspace.review_request(company_id,class_name,applicant,row_id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS review_company ON admin_workspace.review_request(company_id,class_name,state,deadline);
CREATE INDEX IF NOT EXISTS review_owner ON admin_workspace.review_request(company_id,class_name,applicant,created_at DESC);
CREATE TABLE IF NOT EXISTS admin_workspace.review_event (
  serial_no bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, company_id text NOT NULL, class_name text NOT NULL,
  request_id uuid, actor text NOT NULL, kind text NOT NULL CHECK(kind IN ('opened','approved','returned','withdrawn','enabled','disabled')),
  detail text NOT NULL, happened_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,class_name,request_id) REFERENCES admin_workspace.review_request(company_id,class_name,id)
);
CREATE INDEX IF NOT EXISTS review_by_time ON admin_workspace.review_event(company_id,class_name,serial_no DESC);
CREATE TABLE IF NOT EXISTS admin_workspace.review_notice (
  request_id uuid PRIMARY KEY, company_id text NOT NULL, class_name text NOT NULL, recipient text NOT NULL,
  state text NOT NULL DEFAULT 'new' CHECK(state IN ('new','read','archived')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0), sent_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,class_name,request_id) REFERENCES admin_workspace.review_request(company_id,class_name,id)
);
CREATE INDEX IF NOT EXISTS review_recipient ON admin_workspace.review_notice(company_id,class_name,recipient,state,sent_at DESC);
REVOKE ALL ON admin_workspace.review_policy,admin_workspace.review_request,admin_workspace.review_event,admin_workspace.review_notice FROM PUBLIC;
COMMIT;
