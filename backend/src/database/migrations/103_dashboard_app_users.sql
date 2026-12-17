BEGIN;
CREATE TABLE IF NOT EXISTS users.dashboard_app_user_reviewers (
  issuer varchar(200) NOT NULL,
  dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  permissions text[] NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(issuer,dashboard_user_id),
  CHECK(permissions <@ ARRAY['users:read','users:contacts:read','users:posts:read','users:itineraries:read']::text[])
);
CREATE TABLE IF NOT EXISTS users.dashboard_app_user_access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer varchar(200) NOT NULL,
  dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid,
  target_user_id uuid,
  action varchar(40) NOT NULL CHECK(action IN ('LIST','OVERVIEW','POSTS','ITINERARIES')),
  outcome varchar(20) NOT NULL CHECK(outcome IN ('SUCCESS','DENIED','NOT_FOUND')),
  contacts_included boolean NOT NULL DEFAULT false,
  result_count integer NOT NULL DEFAULT 0 CHECK(result_count>=0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_dashboard_app_user_audit_actor
  ON users.dashboard_app_user_access_audit(issuer,dashboard_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dashboard_app_user_audit_target
  ON users.dashboard_app_user_access_audit(target_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dashboard_users_page ON auth.users(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_dashboard_user_posts_page ON explore.posts(user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_dashboard_user_itineraries_page ON itinerary.itineraries(created_by,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_dashboard_user_drafts_page ON itinerary.visited_city_drafts(user_id,created_at DESC,id DESC);
COMMIT;
