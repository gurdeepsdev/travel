BEGIN;
CREATE TABLE IF NOT EXISTS users.entity_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK(target_type IN ('GROUP','COMMUNITY')),
  target_id uuid NOT NULL,
  reason_code text NOT NULL CHECK(reason_code IN ('SPAM','HARASSMENT','HATE_SPEECH','NUDITY_OR_SEXUAL_CONTENT','VIOLENCE','MISINFORMATION','IMPERSONATION','INTELLECTUAL_PROPERTY','OTHER')),
  description varchar(500),status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','UNDER_REVIEW','RESOLVED','DISMISSED')),
  reviewed_by uuid,reviewed_at timestamptz,resolution_note varchar(500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_entity_reports_open ON users.entity_reports(reporter_id,target_type,target_id) WHERE status IN ('PENDING','UNDER_REVIEW');
CREATE INDEX IF NOT EXISTS idx_entity_reports_page ON users.entity_reports(created_at DESC,id DESC);
ALTER TABLE chat.message_reports ADD COLUMN IF NOT EXISTS reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,ADD COLUMN IF NOT EXISTS resolution_note varchar(500),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE TABLE IF NOT EXISTS users.dashboard_report_reviewers (
  issuer varchar(200) NOT NULL,dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  permissions text[] NOT NULL DEFAULT '{}',is_active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(issuer,dashboard_user_id),
  CHECK(permissions <@ ARRAY['reports:read','reports:review','reports:messages:read']::text[])
);
CREATE TABLE IF NOT EXISTS users.dashboard_report_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),report_type text NOT NULL CHECK(report_type IN ('USER','POST','MESSAGE','GROUP','COMMUNITY')),
  report_id uuid NOT NULL,previous_status text NOT NULL,status text NOT NULL CHECK(status IN ('UNDER_REVIEW','RESOLVED','DISMISSED')),
  message varchar(500) NOT NULL CHECK(length(btrim(message)) BETWEEN 1 AND 500),
  issuer varchar(200) NOT NULL,dashboard_user_id varchar(100) NOT NULL,backend_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_dashboard_report_history ON users.dashboard_report_reviews(report_type,report_id,created_at DESC);
CREATE TABLE IF NOT EXISTS users.dashboard_report_access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),issuer varchar(200) NOT NULL,dashboard_user_id varchar(100) NOT NULL,backend_user_id uuid,
  action text NOT NULL CHECK(action IN ('LIST','DETAIL','REVIEW')),report_type text,report_id uuid,
  outcome text NOT NULL CHECK(outcome IN ('SUCCESS','DENIED','NOT_FOUND','CONFLICT')),
  message_content_included boolean NOT NULL DEFAULT false,result_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_dashboard_report_access ON users.dashboard_report_access_audit(issuer,dashboard_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_reports_dashboard_page ON users.users_reports(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_message_reports_dashboard_page ON chat.message_reports(created_at DESC,id DESC);
CREATE OR REPLACE VIEW users.dashboard_reports_queue AS
  SELECT CASE WHEN reported_user_id IS NOT NULL THEN 'USER' ELSE 'POST' END::text AS report_type,
    id,reporter_user_id AS reporter_id,COALESCE(reported_user_id,reported_post_id) AS target_id,reason_code::text,description::text,
    CASE WHEN status='REJECTED' THEN 'DISMISSED' ELSE status END::text AS status,
    created_at::timestamptz,updated_at::timestamptz,reviewed_by,reviewed_at,resolution_note::text
  FROM users.users_reports
  UNION ALL SELECT 'MESSAGE',id,reporter_id,message_id,reason_code,description,status,created_at,updated_at,reviewed_by,reviewed_at,resolution_note FROM chat.message_reports
  UNION ALL SELECT target_type,id,reporter_id,target_id,reason_code,description,status,created_at,updated_at,reviewed_by,reviewed_at,resolution_note FROM users.entity_reports;
COMMIT;
