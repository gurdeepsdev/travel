BEGIN;
CREATE SCHEMA IF NOT EXISTS support;
CREATE TABLE IF NOT EXISTS support.tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject varchar(150) NOT NULL CHECK(length(btrim(subject)) BETWEEN 1 AND 150),
  category text NOT NULL DEFAULT 'GENERAL' CHECK(category IN ('GENERAL','ACCOUNT','TECHNICAL','FEEDBACK','OTHER')),
  status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','IN_PROGRESS','WAITING_FOR_USER','RESOLVED','CLOSED')),
  client_request_id uuid NOT NULL,request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(user_id,client_request_id)
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_owner_page ON support.tickets(user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_owner_status_page ON support.tickets(user_id,status,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS support.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),ticket_id uuid NOT NULL REFERENCES support.tickets(id) ON DELETE CASCADE,
  sender_type text NOT NULL DEFAULT 'USER' CHECK(sender_type IN ('USER','STAFF')),
  sender_user_id uuid,message varchar(4000) NOT NULL CHECK(length(btrim(message)) BETWEEN 1 AND 4000),
  is_internal boolean NOT NULL DEFAULT false,is_initial boolean NOT NULL DEFAULT false,
  client_request_id uuid NOT NULL,request_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(ticket_id,sender_user_id,client_request_id),
  CHECK(sender_type<>'USER' OR (sender_user_id IS NOT NULL AND NOT is_internal)),
  CHECK(NOT is_initial OR (sender_type='USER' AND NOT is_internal))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_support_initial_message ON support.messages(ticket_id) WHERE is_initial;
CREATE INDEX IF NOT EXISTS idx_support_public_thread ON support.messages(ticket_id,created_at,id) WHERE NOT is_internal;
CREATE INDEX IF NOT EXISTS idx_support_reply_rate ON support.messages(sender_user_id,created_at) WHERE sender_type='USER' AND NOT is_initial;
CREATE TABLE IF NOT EXISTS support.access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_user_id uuid NOT NULL,ticket_id uuid,
  action text NOT NULL CHECK(action IN ('CREATE','LIST','DETAIL','REPLY')),
  outcome text NOT NULL CHECK(outcome IN ('SUCCESS','RETRY','NOT_FOUND','CONFLICT','RATE_LIMITED','DENIED')),
  result_count integer NOT NULL DEFAULT 0 CHECK(result_count>=0),created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_support_audit_actor ON support.access_audit(actor_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_audit_ticket ON support.access_audit(ticket_id,created_at DESC) WHERE ticket_id IS NOT NULL;
COMMIT;
