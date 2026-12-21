BEGIN;
ALTER TABLE users.dashboard_report_access_audit
  ADD COLUMN IF NOT EXISTS target_user_id uuid,
  ADD COLUMN IF NOT EXISTS history_scope varchar(20) CHECK(history_scope IN ('received','submitted','owned-entities'));
ALTER TABLE users.dashboard_report_access_audit
  DROP CONSTRAINT IF EXISTS dashboard_report_access_audit_action_check;
ALTER TABLE users.dashboard_report_access_audit
  ADD CONSTRAINT dashboard_report_access_audit_action_check CHECK(action IN ('LIST','DETAIL','REVIEW','HISTORY'));
CREATE INDEX IF NOT EXISTS idx_report_history_audit_user
  ON users.dashboard_report_access_audit(target_user_id,created_at DESC) WHERE target_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_message_report_history_reporter
  ON chat.message_reports(reporter_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_entity_report_history_reporter
  ON users.entity_reports(reporter_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_entity_report_history_target
  ON users.entity_reports(target_type,target_id,created_at DESC,id DESC);
COMMIT;
