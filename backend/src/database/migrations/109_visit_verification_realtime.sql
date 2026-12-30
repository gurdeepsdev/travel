BEGIN;

CREATE TABLE IF NOT EXISTS users.visit_verification_event_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  review_id uuid NOT NULL UNIQUE REFERENCES users.visit_verification_reviews(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  outcome text CHECK (outcome IN ('DISPATCHED','SUPERSEDED','INACTIVE')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_visit_verification_event_pending
  ON users.visit_verification_event_outbox(next_attempt_at,id) WHERE completed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_visit_verification_event_completed
  ON users.visit_verification_event_outbox(completed_at) WHERE completed_at IS NOT NULL;

COMMIT;
