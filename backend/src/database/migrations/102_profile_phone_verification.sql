BEGIN;

ALTER TABLE users.profiles
  ADD COLUMN IF NOT EXISTS phone varchar(16),
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_verified_phone
  ON users.profiles (phone) WHERE phone IS NOT NULL;

CREATE TABLE IF NOT EXISTS users.profile_phone_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  phone varchar(16) NOT NULL,
  provider_reference varchar(200) NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_profile_phone_challenges_user_created
  ON users.profile_phone_challenges (user_id, created_at DESC);

COMMIT;
