BEGIN;
CREATE TABLE IF NOT EXISTS users.visit_review_dashboard_reviewers (
  issuer varchar(200) NOT NULL,
  dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid NOT NULL REFERENCES auth.users(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(issuer,dashboard_user_id),
  UNIQUE(issuer,backend_user_id)
);
ALTER TABLE users.visit_verification_reviews
  ADD COLUMN IF NOT EXISTS dashboard_issuer varchar(200),
  ADD COLUMN IF NOT EXISTS dashboard_user_id varchar(100);
-- No mappings, accounts, allowlist entries or review decisions are auto-created.
COMMIT;
