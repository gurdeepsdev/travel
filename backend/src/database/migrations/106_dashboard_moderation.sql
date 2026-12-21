BEGIN;
CREATE TABLE IF NOT EXISTS users.dashboard_moderation_reviewers (
  issuer varchar(200) NOT NULL,dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  permissions text[] NOT NULL DEFAULT '{}',is_active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(issuer,dashboard_user_id),
  CHECK(permissions <@ ARRAY['moderation:posts:remove','moderation:comments:remove','moderation:messages:remove','moderation:users:suspend','moderation:users:freeze']::text[])
);
CREATE TABLE IF NOT EXISTS users.account_moderation_restrictions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('SUSPENDED','FROZEN')),expires_at timestamptz,
  action_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((kind='SUSPENDED' AND expires_at IS NULL) OR (kind='FROZEN' AND expires_at>created_at))
);
CREATE TABLE IF NOT EXISTS users.dashboard_moderation_actions (
  id uuid PRIMARY KEY,issuer varchar(200) NOT NULL,dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid NOT NULL,idempotency_key uuid NOT NULL,request_hash text NOT NULL,
  target_type text NOT NULL CHECK(target_type IN ('POST','COMMENT','MESSAGE','USER')),target_id uuid NOT NULL,
  action text NOT NULL CHECK(action IN ('REMOVE','SUSPEND','FREEZE')),
  reason varchar(500) NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(issuer,dashboard_user_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_moderation_actions_target ON users.dashboard_moderation_actions(target_type,target_id,created_at DESC);
CREATE TABLE IF NOT EXISTS users.dashboard_moderation_access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),issuer varchar(200) NOT NULL,dashboard_user_id varchar(100) NOT NULL,
  backend_user_id uuid,action_id uuid,target_type text NOT NULL,target_id uuid NOT NULL,action text NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('SUCCESS','RETRY','DENIED','NOT_FOUND','CONFLICT')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_moderation_access_actor ON users.dashboard_moderation_access_audit(issuer,dashboard_user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS users.dashboard_moderation_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),action_id uuid NOT NULL REFERENCES users.dashboard_moderation_actions(id),
  kind text NOT NULL CHECK(kind IN ('DISCONNECT_USER','STORAGE_SYNC')),payload jsonb NOT NULL,
  processed_at timestamptz,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_moderation_effects_pending ON users.dashboard_moderation_effects(created_at) WHERE processed_at IS NULL;
COMMIT;
