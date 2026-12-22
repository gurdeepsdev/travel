BEGIN;
CREATE TABLE IF NOT EXISTS lingua.score_shares (
  attempt_id uuid PRIMARY KEY REFERENCES lingua.attempts(id) ON DELETE CASCADE,
  token varchar(43) NOT NULL UNIQUE CHECK(token ~ '^[A-Za-z0-9_-]{43}$'),
  language_name varchar(100) NOT NULL,lesson_title varchar(150) NOT NULL,
  correct_count smallint NOT NULL CHECK(correct_count>=0),question_count smallint NOT NULL CHECK(question_count>0),
  completed_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,revoked_at timestamptz,
  CHECK(correct_count<=question_count),CHECK(expires_at>created_at)
);
CREATE TABLE IF NOT EXISTS lingua.score_share_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_user_id uuid NOT NULL,attempt_id uuid NOT NULL,
  action text NOT NULL CHECK(action IN ('CREATE','REUSE','REVOKE')),
  outcome text NOT NULL CHECK(outcome IN ('SUCCESS','DENIED','NOT_FOUND','INCOMPLETE','RATE_LIMITED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_lingua_score_share_actor_rate ON lingua.score_share_audit(actor_user_id,created_at)
  WHERE action='CREATE' AND outcome='SUCCESS';
CREATE INDEX IF NOT EXISTS idx_lingua_score_share_audit_attempt ON lingua.score_share_audit(attempt_id,created_at DESC);
COMMIT;
