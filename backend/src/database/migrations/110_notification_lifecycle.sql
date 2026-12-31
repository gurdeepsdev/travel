BEGIN;
CREATE TABLE IF NOT EXISTS notification.comment_alert_windows (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES explore.posts(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(user_id,actor_id,post_id,thread_id)
);
CREATE TABLE IF NOT EXISTS chat.notification_presence (
  session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES chat.conversations(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(session_id,conversation_id)
);
CREATE INDEX IF NOT EXISTS idx_notification_presence_lookup
  ON chat.notification_presence(user_id,conversation_id,expires_at);
COMMIT;
