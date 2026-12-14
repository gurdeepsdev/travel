BEGIN;
CREATE TABLE IF NOT EXISTS users.account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason_code varchar(50) NOT NULL CHECK (reason_code IN
    ('PRIVACY_CONCERNS','NOT_USING_APP','TOO_MANY_NOTIFICATIONS','TECHNICAL_ISSUES','OTHER')),
  message varchar(2000) NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 2000),
  status varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  review_message varchar(1000),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  dashboard_issuer varchar(200),
  dashboard_user_id varchar(100),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status='PENDING' AND reviewed_at IS NULL AND review_message IS NULL)
    OR (status<>'PENDING' AND reviewed_at IS NOT NULL AND review_message IS NOT NULL AND length(btrim(review_message)) BETWEEN 1 AND 1000)),
  CHECK ((dashboard_issuer IS NULL)=(dashboard_user_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_deletion_one_pending
  ON users.account_deletion_requests(user_id) WHERE status='PENDING';
CREATE INDEX IF NOT EXISTS idx_account_deletion_status_page
  ON users.account_deletion_requests(status,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_account_deletion_user_page
  ON users.account_deletion_requests(user_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS users.account_deletion_dashboard_reviewers (
  issuer varchar(200) NOT NULL,
  dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(issuer,dashboard_user_id),
  UNIQUE(issuer,backend_user_id)
);
COMMIT;
